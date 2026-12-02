use fish_store::Store;

const ID: &str = "9fb431e5-71cd-43fa-90c6-ae1d20e38788";
const OTHER: &str = "08692e1c-799d-4ca7-9cd4-2dbb51e7fc69";

#[test]
fn observation_defaults_off_and_retains_identity_and_choice() {
    let temp=tempfile::tempdir().unwrap();
    let store=Store::new(temp.path());
    let initial=store.load_observation(ID).unwrap();
    assert!(!initial.enabled);
    assert_eq!(initial.client_id,ID);
    store.save_observation(true,ID).unwrap();
    let reopened=Store::new(temp.path()).load_observation(OTHER).unwrap();
    assert!(reopened.enabled);
    assert_eq!(reopened.client_id,ID);
    assert!(store.save_observation(false,OTHER).is_err());
    store.save_observation(false,ID).unwrap();
    assert!(!store.load_observation(OTHER).unwrap().enabled);
    assert!(!temp.path().join("connection.json").exists());
}

#[test]
fn invalid_observation_settings_do_not_silently_enable_or_overwrite() {
    let temp=tempfile::tempdir().unwrap();
    let file=temp.path().join("desktop-observation.json");
    let bad=r#"{"version":1,"enabled":"yes","clientId":"bad"}"#;
    std::fs::write(&file,bad).unwrap();
    assert!(Store::new(temp.path()).load_observation(ID).is_err());
    assert_eq!(std::fs::read_to_string(&file).unwrap(),bad);
}
