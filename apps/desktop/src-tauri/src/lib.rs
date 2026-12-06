/// La app de escritorio es la ventana de la interfaz; toda la lógica vive en el servidor local.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error al iniciar NuHealth");
}
