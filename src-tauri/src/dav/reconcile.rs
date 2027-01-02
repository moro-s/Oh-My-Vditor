//! Recovery never resends a business request. A fresh approval is required even
//! when both sides still match the interrupted operation's preconditions.
use super::*;
use serde_json::{json, Value};

pub(in crate::library::dav) fn advice(code: &str) -> &'static str {
    match code {
        "auth" => "重新验证账号和应用密码",
        "denied" => "检查远端目录权限",
        "parent" => "核对父目录和路径冲突，再重新比较",
        "changed" | "stale" | "conflict" => "版本已变，重新比较并处理冲突",
        "locked" | "busy" => "等待文件或执行器解除占用",
        "later" => "服务限流或暂不可用，稍后重新比较",
        "space" => "清理远端配额后重新比较",
        "no-space" => "释放本机空间后重新比较",
        "timeout" => "请求超时，恢复连接后先核对结果",
        "offline" => "检查网络，恢复连接后先核对结果",
        "pending" | "cancelled" => "停止传输，重新核对已提交项",
        "state" | "backup" => "导出本机稿，检查私有记录、备份和目录权限",
        _ => "保留现场，检查服务和本机状态后重新比较",
    }
}

pub(super) fn io_error(e: std::io::Error) -> &'static str {
    if e.kind() == std::io::ErrorKind::StorageFull {
        "no-space"
    } else {
        "backup"
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Backup {
    pub path: String,
    pub content: Content,
    identity: storage::Id,
}

impl Session {
    fn empty(&self) -> State {
        State {
            schema: 2,
            binding: self.binding.clone(),
            base: Baseline::new(),
            versions: BTreeMap::new(),
            pending: None,
            awaiting: Vec::new(),
            blocked: false,
            backups: BTreeMap::new(),
            disputed: Paths::new(),
            batch: None,
            success: None,
        }
    }
    pub(super) fn load(&self) -> Result<State> {
        let path = self.private.path.join("dav-transfer.json");
        if !path.try_exists().map_err(|_| "state")? {
            if self
                .private
                .path
                .join("dav-initialized")
                .try_exists()
                .map_err(|_| "state")?
            {
                return Err("state");
            }
            return Ok(self.empty());
        }
        let (file, _) = storage::binary(&path).map_err(|_| "state")?;
        let (state, sum): (State, String) =
            serde_json::from_reader(std::io::BufReader::new(file)).map_err(|_| "state")?;
        if state.schema != 2
            || state.binding != self.binding
            || hash(serde_json::to_vec(&state).map_err(|_| "state")?) != sum
        {
            return Err("state");
        }
        for (id, proof) in &state.backups {
            let mut f = self.open_backup(*id, proof)?;
            verify(&mut f, &proof.content).map_err(|_| "backup")?;
        }
        Ok(state)
    }
    fn open_backup(&self, id: Uuid, proof: &Backup) -> Result<File> {
        let (file, identity) =
            storage::binary(&self.private.path.join(format!("{id}.bak"))).map_err(|_| "backup")?;
        if identity != proof.identity {
            return Err("backup");
        }
        Ok(file)
    }
    pub(super) fn saved_bytes(&self, state: &State, id: Uuid) -> Result<Vec<u8>> {
        let proof = state.backups.get(&id).ok_or("backup")?;
        let mut file = self.open_backup(id, proof)?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).map_err(|_| "backup")?;
        if hash(&bytes) != proof.content.sha256 || bytes.len() as u64 != proof.content.bytes {
            return Err("backup");
        }
        Ok(bytes)
    }
    pub(super) fn retain(
        &self,
        state: &mut State,
        id: Uuid,
        path: &str,
        content: &Content,
        body: &[u8],
    ) -> Result<()> {
        let name = self.private.path.join(format!("{id}.bak"));
        let mut file = File::create_new(&name).map_err(io_error)?;
        file.write_all(body)
            .and_then(|_| file.sync_all())
            .map_err(io_error)?;
        let identity = storage::transaction::staged_id(&file)?;
        drop(file);
        let proof = Backup {
            path: path.to_owned(),
            content: content.clone(),
            identity,
        };
        verify(&mut self.open_backup(id, &proof)?, content)?;
        state.backups.insert(id, proof);
        Ok(())
    }
    // Only an explicit reset of corrupt records. The sealed bytes and all
    // private backups remain available for offline inspection.
    pub(in crate::library::dav) fn rebuild(&mut self) -> Result<Value> {
        self.cancel();
        let _pin = self.private.pin()?;
        let _lock = self.lock()?;
        if !matches!(self.load(), Err("state" | "backup")) {
            return Err("state-valid");
        }
        let path = self.private.path.join("dav-transfer.json");
        let id = Uuid::new_v4();
        if path.try_exists().map_err(|_| "state")? {
            let (mut file, _) = storage::binary(&path).map_err(|_| "state")?;
            let mut archive = File::create_new(self.private.path.join(format!("{id}.invalid")))
                .map_err(io_error)?;
            std::io::copy(&mut file, &mut archive).map_err(io_error)?;
            archive.sync_all().map_err(io_error)?;
        }
        self.save(&self.empty())?;
        Ok(json!({"quarantine":id}))
    }
    pub(in crate::library::dav) fn export_local(&self, path: &str) -> Result<Value> {
        let _pin = self.private.pin()?;
        let _lock = self.lock()?;
        let local = self.scan(&self.empty())?;
        let entry = local
            .files
            .get(path)
            .filter(|e| e.content.kind == Kind::Note)
            .ok_or("note")?;
        let (_pins, file) = checked(&self.local, &local, path)?;
        let mut text = String::new();
        file.ok_or("note")?
            .read_to_string(&mut text)
            .map_err(|_| "read")?;
        Ok(json!({"text":text,"sha256":entry.content.sha256}))
    }
    pub(super) async fn finish(&self, out: &mut Outcome) -> Result<()> {
        let mut f = self.snapshot().await?;
        if !f.view.plan.steps.is_empty() || f.state.batch.is_some() {
            out.remaining = Some(f.view.plan.steps.len());
            return Err("remaining");
        }
        f.state.success = Some(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_err(|_| "clock")?
                .as_millis(),
        );
        self.save(&f.state)
    }
    pub(in crate::library::dav) async fn recover(&mut self) -> Result<Value> {
        self.cancel();
        let _pin = self.private.pin()?;
        let _lock = self.lock()?;
        let state = self.load()?;
        if state.blocked {
            return Err("unsafe");
        }
        if !state.unverified() {
            return Ok(json!({"status":"compare"}));
        }
        // An explicitly approved image may be the first file committed,
        // before any note links to it. Recover exactly the journalled paths.
        let mut state = state;
        let intents = state
            .pending
            .iter()
            .chain(&state.awaiting)
            .cloned()
            .collect::<Vec<_>>();
        for op in &intents {
            if let Some(task) = &op.multipart {
                let bucket = self
                    .remote
                    .s3
                    .as_ref()
                    .filter(|b| b.mode != crate::library::dav::s3::Mode::ReadOnly && op.to_server)
                    .ok_or("unsupported")?;
                let size = op.expected.as_ref().ok_or("state")?.bytes;
                bucket
                    .cleanup(&self.remote.client, &op.path, task, size as usize)
                    .await?;
            }
            if manifest::attachment(&op.path) && !manifest::managed(&op.path) {
                state
                    .base
                    .entry(op.path.clone())
                    .or_insert(Checkpoint::Absent);
            }
        }
        // Apache can briefly expose a weak tag after a committed PUT.
        // Only repeat the read-only observation, never the interrupted write.
        let mut f = match self.observe(state.clone()).await {
            Err("weak") => {
                tokio::time::sleep(Duration::from_secs(2)).await;
                self.observe(state).await?
            }
            other => other?,
        };
        let mut result = json!({"status":"compare"});
        for op in intents {
            let p = &op.path;
            let local = f.local.files.get(p);
            let remote = f.view.contents.get(p);
            let tag = f.view.versions.get(p).and_then(|i| i.tag.clone());
            let (source, target, old) = if op.to_server {
                (local == op.local.as_ref(), remote, tag == op.version)
            } else {
                (
                    remote == op.expected.as_ref() && tag == op.version,
                    local.map(|e| &e.content),
                    local == op.local.as_ref(),
                )
            };
            let _pins = checked(&self.local, &f.local, p)?;
            self.remote.unchanged(p, f.view.versions.get(p)).await?;
            let status =
                if source && target == op.expected.as_ref() && (!op.to_server || tag != op.version)
                {
                    f.state.base.insert(
                        p.clone(),
                        op.expected.map_or(Checkpoint::Absent, Checkpoint::Present),
                    );
                    if let Some(version) = tag {
                        f.state.versions.insert(p.clone(), version);
                    } else {
                        f.state.versions.remove(p);
                    }
                    f.state.disputed.remove(p);
                    "verified"
                } else if source && old && target == op.prior.as_ref() {
                    "reconfirm"
                } else {
                    f.state.disputed.insert(p.clone());
                    f.state.batch = None;
                    "conflict"
                };
            if result["status"] != "conflict" {
                result = json!({"status":status,"path":p,"refresh":!op.to_server});
            }
        }
        f.state.pending = None;
        f.state.awaiting.clear();
        self.save(&f.state)?;
        Ok(result)
    }
}
