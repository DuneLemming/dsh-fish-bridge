use fish_core::contract::validate_capabilities;
use serde_json::json;

#[test]
fn additive_observation_capability_preserves_legacy_behavior() {
    let old=json!({"conversation":2,"attachments":null});
    let value=validate_capabilities(Some(&old)).unwrap().unwrap();
    assert!(value.get("desktopObservation").is_none());
    let new=json!({"conversation":2,"attachments":null,"desktopObservation":1});
    assert_eq!(validate_capabilities(Some(&new)).unwrap().unwrap()["desktopObservation"],1);
}

#[test]
fn unknown_observation_protocol_is_not_silently_enabled() {
    for version in [json!(true),json!("1"),json!(2),json!(-1)] {
        let status=json!({"conversation":2,"attachments":null,"desktopObservation":version});
        assert!(validate_capabilities(Some(&status)).is_err());
    }
}
