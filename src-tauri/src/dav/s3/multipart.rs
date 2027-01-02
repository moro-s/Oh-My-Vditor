use super::*;
const PART: usize = 8 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::library::dav) struct Upload {
    id: String,
    parts: Vec<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Started {
    bucket: String,
    key: String,
    upload_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Parts {
    bucket: String,
    key: String,
    upload_id: String,
    is_truncated: bool,
    #[serde(default)]
    part: Vec<Part>,
}
#[derive(Deserialize)]
struct Part {
    #[serde(rename = "PartNumber")]
    number: usize,
    #[serde(rename = "Size")]
    size: usize,
    #[serde(rename = "ETag")]
    tag: String,
}
#[derive(Deserialize)]
struct Completed {
    #[serde(rename = "ETag")]
    tag: String,
}

impl Bucket {
    // Compare against the verified bytes retained before recording the intent.
    // This is the last read before PUT, DELETE or CompleteMultipartUpload. It
    // cannot prevent a competing writer between this read and the mutation.
    async fn recheck(
        &self,
        client: &Client,
        path: &str,
        prior: Option<(&str, &[u8])>,
    ) -> Result<()> {
        if self.mode != Mode::Compatible {
            return Ok(());
        }
        let Some((tag, mut expected)) = prior else {
            return match self.head(client, path).await {
                Err("missing") => Ok(()),
                Ok(_) => Err("changed"),
                Err(e) => Err(e),
            };
        };
        let mut response = self.get(client, path, tag).await?;
        if response.status() == 404 {
            return Err("changed");
        }
        remote::status(&response, &[200])?;
        remote::original(&response)?;
        if etag(&response)? != tag {
            return Err("changed");
        }
        while let Some(part) = response.chunk().await.map_err(http::transport)? {
            expected = expected.strip_prefix(part.as_ref()).ok_or("changed")?;
        }
        if !expected.is_empty() {
            return Err("changed");
        }
        Ok(())
    }

    pub(in crate::library::dav) async fn change(
        &self,
        client: &Client,
        path: &str,
        prior: Option<(&str, &[u8])>,
        body: Option<Vec<u8>>,
        mut record: impl FnMut(&Upload) -> Result<()>,
    ) -> Result<Option<String>> {
        if self.mode == Mode::ReadOnly {
            return Err("unsupported");
        }
        let condition = (self.mode == Mode::Conditional)
            .then(|| prior.map_or(("if-none-match", "*"), |(v, _)| ("if-match", v)));
        if body.as_ref().is_none_or(|data| data.len() <= PART) {
            self.recheck(client, path, prior).await?;
        }
        let Some(data) = body else {
            prior.ok_or("missing")?;
            let r = self
                .send(client, "DELETE", path, &[], condition, vec![])
                .await?;
            remote::status(&r, &[204])?;
            return Ok(None);
        };
        if data.len() <= PART {
            let r = self.send(client, "PUT", path, &[], condition, data).await?;
            remote::status(&r, &[200])?;
            return Ok(Some(etag(&r)?));
        }
        let r = self
            .send(client, "POST", path, &[("uploads", "")], None, vec![])
            .await?;
        let start: Started = xml(r, "InitiateMultipartUploadResult").await?;
        if start.bucket != self.target.bucket
            || start.key != format!("{}/{}", self.target.prefix, path)
            || start.upload_id.is_empty()
            || start.upload_id.len() > 2048
        {
            return Err("incomplete");
        }
        let mut task = Upload {
            id: start.upload_id,
            parts: vec![],
        };
        record(&task)?;
        let mut complete = String::from("<CompleteMultipartUpload>");
        for (i, bytes) in data.chunks(PART).enumerate() {
            let n = (i + 1).to_string();
            let query = [("uploadId", task.id.as_str()), ("partNumber", &n)];
            let r = self
                .send(client, "PUT", path, &query, None, bytes.to_vec())
                .await?;
            remote::status(&r, &[200])?;
            let tag = etag(&r)?;
            complete.push_str(&format!(
                "<Part><PartNumber>{n}</PartNumber><ETag>{}</ETag></Part>",
                quick_xml::escape::escape(&tag)
            ));
            task.parts.push(tag);
            record(&task)?;
        }
        complete.push_str("</CompleteMultipartUpload>");
        self.recheck(client, path, prior).await?;
        let r = self
            .send(
                client,
                "POST",
                path,
                &[("uploadId", &task.id)],
                condition,
                complete.into_bytes(),
            )
            .await?;
        // S3 may send an embedded Error after a 200 status.
        let result: Completed = xml(r, "CompleteMultipartUploadResult").await?;
        if !listing::strong(&result.tag) {
            return Err("weak");
        }
        Ok(Some(result.tag))
    }

    // Only abort a journalled upload, never enumerate/abort other writers' tasks.
    pub(in crate::library::dav) async fn cleanup(
        &self,
        client: &Client,
        path: &str,
        task: &Upload,
        size: usize,
    ) -> Result<()> {
        let query = [("uploadId", task.id.as_str())];
        let r = self.send(client, "GET", path, &query, None, vec![]).await?;
        if r.status() == 404 {
            return Ok(());
        }
        let result: Parts = xml(r, "ListPartsResult").await?;
        if result.bucket != self.target.bucket
            || result.key != format!("{}/{}", self.target.prefix, path)
            || result.upload_id != task.id
            || result.is_truncated
            || result.part.len() < task.parts.len()
            || result.part.len() > task.parts.len() + 1
            || result.part.len() > size.div_ceil(PART)
        {
            return Err("pending");
        }
        for (i, part) in result.part.iter().enumerate() {
            if part.number != i + 1
                || part.size != PART.min(size - i * PART)
                || !listing::strong(&part.tag)
                || task.parts.get(i).is_some_and(|v| *v != part.tag)
            {
                return Err("pending");
            }
        }
        let response = self
            .send(client, "DELETE", path, &query, None, vec![])
            .await?;
        remote::status(&response, &[204, 404])?;
        let check = self.send(client, "GET", path, &query, None, vec![]).await?;
        if check.status() != 404 {
            return Err("pending");
        }
        Ok(())
    }
}
