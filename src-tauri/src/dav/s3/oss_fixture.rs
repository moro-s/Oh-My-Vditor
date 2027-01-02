//! Interactive acceptance only. No saved binding, no admission, no production commands.
use super::*;
use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult};
use uuid::Uuid;

pub(super) const BASIC: &str = "基础 +#.md";
const CAS: &str = "conditions.md";

struct Run<'a> {
    bucket: &'a Bucket,
    client: &'a Client,
    nonce: Uuid,
}

impl Run<'_> {
    fn bytes(&self, n: u8) -> Vec<u8> {
        format!("OMV fixture {} {n}\n", self.nonce).into_bytes()
    }

    async fn read(&self, path: &str) -> Result<(u8, String)> {
        let head = self.bucket.head(self.client, path).await?;
        let tag = head.tag.ok_or("weak")?;
        if head.bytes != Some(self.bytes(1).len() as u64) {
            return Err("foreign");
        }
        let r = self
            .bucket
            .send(self.client, "GET", path, &[], None, vec![])
            .await?;
        remote::status(&r, &[200])?;
        if etag(&r)? != tag {
            return Err("changed");
        }
        let data = limited(r).await?;
        let n = (1..=4).find(|n| self.bytes(*n) == data).ok_or("foreign")?;
        Ok((n, tag))
    }

    async fn expect(&self, path: &str, n: u8) -> Result<String> {
        let (actual, tag) = self.read(path).await?;
        if actual != n {
            return Err("mismatch");
        }
        println!("OSS verified {n} {} {}", hash(self.bytes(n)), hash(&tag));
        Ok(tag)
    }

    async fn mutate(
        &self,
        step: &str,
        path: &str,
        value: Option<u8>,
        condition: Option<(&str, &str)>,
    ) -> Result<u16> {
        let method = if value.is_some() { "PUT" } else { "DELETE" };
        let body = value.map(|n| self.bytes(n)).unwrap_or_default();
        let r = self
            .bucket
            .send(self.client, method, path, &[], condition, body)
            .await?;
        let code = r.status().as_u16();
        println!("OSS step {step} {code}");
        Ok(code)
    }

    async fn empty(&self) -> Result<()> {
        if !self.bucket.inventory(self.client).await?.is_empty() {
            return Err("occupied");
        }
        Ok(())
    }

    async fn basic(&self) -> Result<()> {
        for n in [1, 2] {
            if self
                .mutate(
                    if n == 1 { "create" } else { "replace" },
                    BASIC,
                    Some(n),
                    None,
                )
                .await?
                != 200
            {
                return Err("put");
            }
            let tag = self.expect(BASIC, n).await?;
            let list = self.bucket.inventory(self.client).await?;
            if list.len() != 1 {
                return Err("listing-size");
            }
            let item = list.get(BASIC).ok_or("listing-key")?;
            if item.tag.as_ref() != Some(&tag) {
                return Err("listing-tag");
            }
            if item.bytes != Some(self.bytes(n).len() as u64) {
                return Err("listing-bytes");
            }
        }
        self.expect(BASIC, 2).await?;
        if self.mutate("remove", BASIC, None, None).await? != 204 {
            return Err("delete");
        }
        self.empty().await
    }

    async fn conditions(&self) -> Result<bool> {
        let new = Some(("if-none-match", "*"));
        let create = self.mutate("conditional-create", CAS, Some(1), new).await?;
        let mut safe = create == 200;
        // Seed only the disposable key if the service explicitly rejects conditional PUT.
        if !safe {
            if !matches!(create, 400 | 405 | 501) {
                return Err("create");
            }
            self.empty().await?;
            if self.mutate("seed", CAS, Some(1), None).await? != 200 {
                return Err("seed");
            }
        }
        let old = self.expect(CAS, 1).await?;
        let duplicate = self.mutate("duplicate", CAS, Some(2), new).await?;
        safe &= duplicate == 412;
        let (n, tag) = self.read(CAS).await?;
        if !matches!(duplicate, 200 | 400 | 405 | 412 | 501) {
            return Err("duplicate");
        }
        safe &= n == 1 && tag == old;
        let replace = self
            .mutate(
                "conditional-replace",
                CAS,
                Some(3),
                Some(("if-match", &tag)),
            )
            .await?;
        safe &= replace == 200;
        if replace != 200 {
            if !matches!(replace, 400 | 405 | 501) {
                return Err("replace");
            }
            self.expect(CAS, n).await?;
            if self.mutate("advance", CAS, Some(3), None).await? != 200 {
                return Err("advance");
            }
        }
        let current = self.expect(CAS, 3).await?;
        if current == old {
            return Err("weak");
        }
        let stale = Some(("if-match", old.as_str()));
        let overwrite = self.mutate("stale-put", CAS, Some(4), stale).await?;
        let (n, tag) = self.read(CAS).await?;
        if tag == old {
            return Err("weak");
        }
        safe &= overwrite == 412 && n == 3 && tag == current;
        let delete = self.mutate("stale-delete", CAS, None, stale).await?;
        safe &= delete == 412;
        if self.bucket.inventory(self.client).await?.is_empty() {
            self.bucket.missing(self.client, CAS).await?;
            println!("OSS result stale-deleted");
            return Ok(false);
        }
        let remaining = self.expect(CAS, n).await?;
        safe &= remaining == tag;
        let remove = self
            .mutate(
                "conditional-delete",
                CAS,
                None,
                Some(("if-match", &remaining)),
            )
            .await?;
        safe &= remove == 204;
        Ok(safe && self.empty().await.is_ok())
    }

    // Never iterate and delete a listing. Only our two exact keys with this run's payload.
    async fn clean(&self) -> Result<()> {
        for path in [BASIC, CAS] {
            match self.read(path).await {
                Err("missing") => continue,
                Err(e) => return Err(e),
                Ok(_) => {}
            }
            if self.mutate("cleanup", path, None, None).await? != 204 {
                return Err("cleanup");
            }
            self.bucket.missing(self.client, path).await?;
        }
        self.empty().await
    }
}

async fn exercise(bucket: &Bucket, client: &Client) -> Result<bool> {
    let run = Run {
        bucket,
        client,
        nonce: Uuid::new_v4(),
    };
    run.empty().await?;
    let result = async {
        run.basic().await?;
        println!("OSS result basic-ok");
        run.conditions().await
    }
    .await;
    let clean = run.clean().await;
    println!(
        "OSS result {}",
        if clean.is_ok() {
            "clean"
        } else {
            "check-residue"
        }
    );
    clean?;
    result
}

pub(super) async fn confirm(
    window: &tauri::WebviewWindow,
    mut bucket: Bucket,
    client: &Client,
) -> Result<()> {
    if bucket.target.prefix != "omv-test"
        || !bucket.target.virtual_host
        || bucket.target.oss_region().is_none()
    {
        return Err("oss");
    }
    let id = Uuid::new_v4();
    bucket.target.prefix = format!("omv-test/omv-{id}");
    let answer=AsyncMessageDialog::new().set_parent(window).set_title("OSS · 确认读写验收")
        .set_description(format!("请核对私有测试桶 {} 和目录 {}/。\n只在新目录创建、读回、覆盖和删除两个虚构文件，含过期条件测试。会产生少量请求与流量费用。请勿在此目录进行其他操作。继续吗？",bucket.target.bucket,bucket.target.prefix))
        .set_buttons(MessageButtons::YesNo).show().await;
    if answer != MessageDialogResult::Yes {
        return Err("cancelled");
    }
    println!("OSS run {id}");
    let result = exercise(&bucket, client).await;
    let msg = match result {
        Ok(true) => "基础读写、条件检查和清理通过。仍需完成其余专项验收。",
        Ok(false) => "基础读写和清理通过，条件保护未通过。保持只读。",
        Err(_) => "未完成全部检查。请核对测试目录是否有残留。",
    };
    println!(
        "OSS result {}",
        match result {
            Ok(true) => "conditions-ok",
            Ok(false) => "unsafe",
            Err(code) => code,
        }
    );
    AsyncMessageDialog::new()
        .set_parent(window)
        .set_title("OSS · 验收结果")
        .set_description(format!(
            "{msg}\n目录 {}/\n未保存绑定。关闭此提示后测试窗口会退出。",
            bucket.target.prefix
        ))
        .show()
        .await;
    window.destroy().map_err(|_| "cancelled")?;
    Ok(())
}

#[test]
#[ignore]
fn s3_oss_cleanup_without_listing() {
    use super::tests::Lab;
    tauri::async_runtime::block_on(async {
        let mut lab = Lab::new(false);
        let mut bucket = lab.bucket();
        bucket.target.prefix = "notes/omv-check".into();
        let before =
            lab.control(serde_json::json!({"put":{"neighbor.md":"sentinel"},"mode":"scope"}));
        assert_eq!(exercise(&bucket, &lab.client).await, Err("scope"));
        let after = lab.control(serde_json::json!({}));
        assert_eq!(before["files"], after["files"]);
        assert_ne!(before["writes"], after["writes"]);
        let other = lab.control(serde_json::json!({"put":{"omv-check/基础 +#.md":format!("OMV fixture {} 1\n",Uuid::new_v4())}}));
        let run = Run {
            bucket: &bucket,
            client: &lab.client,
            nonce: Uuid::new_v4(),
        };
        assert_eq!(run.clean().await, Err("foreign"));
        assert_eq!(other["files"], lab.control(serde_json::json!({}))["files"]);
    })
}

#[test]
#[ignore]
fn s3_oss_disposable_scope() {
    use super::tests::Lab;
    tauri::async_runtime::block_on(async {
        let mut lab = Lab::new(false);
        let mut bucket = lab.bucket();
        bucket.target.prefix = "notes/omv-check".into();
        let before = lab.control(serde_json::json!({"put":{"neighbor.md":"sentinel"}}));
        for (mode, safe) in [("", true), ("ignore", false), ("reject-condition", false)] {
            lab.control(serde_json::json!({"mode":mode}));
            assert_eq!(exercise(&bucket, &lab.client).await, Ok(safe));
            let after = lab.control(serde_json::json!({}));
            assert_eq!(before["files"], after["files"]);
        }
        let occupied =
            lab.control(serde_json::json!({"put":{"omv-check/conditions.md":"foreign"}}));
        assert_eq!(exercise(&bucket, &lab.client).await, Err("occupied"));
        let run = Run {
            bucket: &bucket,
            client: &lab.client,
            nonce: Uuid::new_v4(),
        };
        assert_eq!(run.clean().await, Err("foreign"));
        let after = lab.control(serde_json::json!({}));
        assert_eq!(occupied["files"], after["files"]);
        assert_eq!(occupied["writes"], after["writes"]);
    })
}
