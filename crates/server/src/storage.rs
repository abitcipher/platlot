//! Object storage for photos (RustFS or any S3-compatible service). Devices
//! never talk to it: the server checks access and content, then reads and
//! writes objects itself. Settings come from the environment:
//! S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY, optional S3_REGION.
//! Without S3_ENDPOINT the server runs without photo sync.

use anyhow::{Context, Result, bail};
use s3::BucketConfiguration;
use s3::bucket::Bucket;
use s3::creds::Credentials;
use s3::region::Region;

pub struct Storage {
    bucket: Box<Bucket>,
}

pub struct StorageConfig {
    pub endpoint: String,
    pub bucket: String,
    pub access_key: String,
    pub secret_key: String,
    pub region: String,
}

impl StorageConfig {
    /// None when S3_ENDPOINT is not set.
    pub fn from_env() -> Result<Option<Self>> {
        let Ok(endpoint) = std::env::var("S3_ENDPOINT") else {
            return Ok(None);
        };
        let var = |name: &str| {
            std::env::var(name).with_context(|| format!("{name} is not set (S3_ENDPOINT is)"))
        };
        Ok(Some(Self {
            endpoint,
            bucket: std::env::var("S3_BUCKET").unwrap_or_else(|_| "platlot".into()),
            access_key: var("S3_ACCESS_KEY")?,
            secret_key: var("S3_SECRET_KEY")?,
            region: std::env::var("S3_REGION").unwrap_or_else(|_| "us-east-1".into()),
        }))
    }
}

impl Storage {
    /// Connects and creates the bucket if it does not exist yet.
    pub async fn connect(cfg: &StorageConfig) -> Result<Self> {
        let region = Region::Custom {
            region: cfg.region.clone(),
            endpoint: cfg.endpoint.clone(),
        };
        let credentials = Credentials::new(
            Some(&cfg.access_key),
            Some(&cfg.secret_key),
            None,
            None,
            None,
        )?;
        let bucket =
            Bucket::new(&cfg.bucket, region.clone(), credentials.clone())?.with_path_style();
        if !bucket.exists().await.context("checking the S3 bucket")? {
            let created = Bucket::create_with_path_style(
                &cfg.bucket,
                region,
                credentials,
                BucketConfiguration::default(),
            )
            .await
            .context("creating the S3 bucket")?;
            if !created.success() {
                bail!(
                    "creating bucket {}: HTTP {} {}",
                    cfg.bucket,
                    created.response_code,
                    created.response_text
                );
            }
            tracing::info!("created bucket {}", cfg.bucket);
        }
        Ok(Self { bucket })
    }

    pub async fn put(&self, key: &str, bytes: &[u8], content_type: &str) -> Result<()> {
        let res = self
            .bucket
            .put_object_with_content_type(key, bytes, content_type)
            .await?;
        if !(200..300).contains(&res.status_code()) {
            bail!("storing {key}: HTTP {}", res.status_code());
        }
        Ok(())
    }

    /// The object's bytes, or None when it does not exist.
    pub async fn get(&self, key: &str) -> Result<Option<Vec<u8>>> {
        let res = self.bucket.get_object(key).await?;
        match res.status_code() {
            200 => Ok(Some(res.to_vec())),
            404 => Ok(None),
            code => bail!("reading {key}: HTTP {code}"),
        }
    }
}
