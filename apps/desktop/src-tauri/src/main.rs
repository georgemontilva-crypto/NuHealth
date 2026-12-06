// En Windows evita que se abra una consola junto a la app en las versiones de producción.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    nuhealth_lib::run()
}
