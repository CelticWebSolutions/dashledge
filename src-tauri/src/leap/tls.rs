//! TLS for LEAP. A Lutron bridge presents a certificate its own CA signed, for a name
//! that never matches the address the user typed, and asks for the client certificate
//! it signed when it was paired. So the verifier trusts that one CA only, for that one
//! connection, and checks the chain and the handshake signatures without a hostname.

use std::sync::Arc;

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, RootCertStore, SignatureScheme};
use rustls_pki_types::pem::PemObject;

/// Trusts certificates the pinned CA signed, whatever name they carry, and the pinned
/// certificate itself: a Caseta bridge's LEAP port presents its self-signed CA as its own
/// certificate, which webpki refuses as a CA used as an end entity (OpenSSL, which
/// pylutron-caseta uses, accepts it).
#[derive(Debug)]
struct PinnedCa {
    roots: RootCertStore,
    pinned: Vec<CertificateDer<'static>>,
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for PinnedCa {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        _name: &ServerName<'_>,
        _ocsp: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        // Exactly the certificate saved at pairing. The handshake signature still proves
        // the bridge holds its key (verify_tls12/13_signature below).
        if self.pinned.iter().any(|p| p.as_ref() == end_entity.as_ref()) {
            return Ok(ServerCertVerified::assertion());
        }
        let cert = rustls::server::ParsedCertificate::try_from(end_entity)?;
        rustls::client::verify_server_cert_signed_by_trust_anchor(
            &cert,
            &self.roots,
            intermediates,
            now,
            self.provider.signature_verification_algorithms.all,
        )?;
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }
    fn verify_tls13_signature(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider.signature_verification_algorithms.supported_schemes()
    }
}

/// A client configuration that presents `cert`/`key` and trusts only `ca`.
pub(crate) fn client_config(key_pem: &str, cert_pem: &str, ca_pem: &str) -> Result<Arc<rustls::ClientConfig>, String> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut roots = RootCertStore::empty();
    let pinned = CertificateDer::pem_slice_iter(ca_pem.as_bytes())
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "The bridge’s CA certificate can’t be read.")?;
    for cert in &pinned {
        roots.add(cert.clone()).map_err(|_| "The bridge’s CA certificate can’t be used.")?;
    }
    if roots.is_empty() {
        return Err("The bridge’s CA certificate is missing.".into());
    }
    let chain = CertificateDer::pem_slice_iter(cert_pem.as_bytes())
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "The pairing certificate can’t be read.")?;
    if chain.is_empty() {
        return Err("The pairing certificate is missing.".into());
    }
    let key = PrivateKeyDer::from_pem_slice(key_pem.as_bytes()).map_err(|_| "The pairing key can’t be read.")?;
    let mut config = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(|_| "TLS isn’t available.")?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(PinnedCa { roots, pinned, provider }))
        .with_client_auth_cert(chain, key)
        .map_err(|_| "The pairing certificate and key don’t match.")?;
    // pylutron-caseta connects with server_hostname="": the bridge expects no SNI.
    config.enable_sni = false;
    Ok(Arc::new(config))
}

/// The name rustls needs for the handshake; the verifier ignores it.
pub(crate) fn server_name(host: &str) -> Result<ServerName<'static>, String> {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        return Ok(ServerName::IpAddress(ip.into()));
    }
    ServerName::try_from(host.to_string()).map_err(|_| "That bridge address isn’t a host name or IP address.".into())
}
