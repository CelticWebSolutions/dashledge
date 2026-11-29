use reqwest::{Client, Url};
use serde_json::{json, Value};
use std::time::Duration;

fn store() -> Url {
    Url::parse("https://data.alpaca.markets").unwrap()
}

pub fn credentials() -> Result<Value, String> {
    let raw = crate::vault::get("alpaca", &store())?
        .key
        .ok_or("Connect Alpaca in Settings › Connections to stream live trades.")?;
    serde_json::from_str(&raw).map_err(|_| "Reconnect Alpaca in Settings › Connections.".into())
}

/// Whether Alpaca keys are saved, for Settings to show: "connected" or "none". The keys
/// stay in the vault. A locked or unreadable vault is an error, so Settings says it
/// couldn't check instead of showing a connected account as disconnected.
#[tauri::command]
pub fn markets_status(window: tauri::WebviewWindow) -> Result<String, String> {
    if window.label() != "settings" {
        return Err("Open Settings.".into());
    }
    let saved = crate::vault::get("alpaca", &store())?.key.is_some_and(|key| !key.is_empty());
    Ok(if saved { "connected" } else { "none" }.into())
}

#[tauri::command]
pub async fn markets_connect(
    window: tauri::WebviewWindow,
    key: String,
    secret: String,
) -> Result<(), String> {
    if window.label() != "settings" {
        return Err("Open Settings.".into());
    }
    let (key, secret) = (key.trim(), secret.trim());
    if key.is_empty() != secret.is_empty() {
        return Err("Enter both the key ID and secret.".into());
    }
    let entry = if key.is_empty() {
        String::new()
    } else {
        let response = Client::builder()
            .timeout(Duration::from_secs(12))
            .build()
            .map_err(|e| e.to_string())?
            .get("https://data.alpaca.markets/v2/stocks/SPY/snapshot?feed=iex")
            .header("APCA-API-KEY-ID", key)
            .header("APCA-API-SECRET-KEY", secret)
            .send()
            .await
            .map_err(|_| "Could not reach Alpaca.")?;
        if !response.status().is_success() {
            return Err(format!(
                "Alpaca returned HTTP {}. Check your data credentials.",
                response.status()
            ));
        }
        json!({"key":key,"secret":secret}).to_string()
    };
    crate::vault::set("alpaca", &store(), entry)?;
    crate::widget_host::restart_markets();
    Ok(())
}
