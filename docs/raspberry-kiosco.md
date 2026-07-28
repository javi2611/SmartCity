# Arranque en kiosco — Raspberry Pi OS Bookworm

Bookworm usa Wayland (labwc o wayfire). Se instala como servicio de usuario.

```bash
sudo apt install -y chromium-browser unclutter
mkdir -p ~/.config/systemd/user
cp infra/rpi/kiosk.service ~/.config/systemd/user/
# ajustar el puerto del sistema que muestra esta Pi
sed -i 's/8083/8081/' ~/.config/systemd/user/kiosk.service    # p. ej. eléctrico
systemctl --user daemon-reload
systemctl --user enable --now kiosk
sudo loginctl enable-linger $USER      # arranca sin sesión iniciada
```

## Detalles que importan

- `--overscroll-history-navigation=0` — sin esto, un deslizamiento sobre la
  pantalla táctil hace "retroceder" al navegador y saca al operador del tablero.
  Es el fallo más frecuente en maquetas con Raspberry.
- `ExecStartPre` espera a que el contenedor responda en `/health` antes de abrir
  Chromium. Sin eso, tras un corte de energía el navegador abre una página de error
  y ahí se queda.
- `unclutter` oculta el puntero del mouse.
- Desactivar el protector de pantalla y la gestión de energía en
  `~/.config/wayfire.ini` o el autostart de labwc.

## Ajustes de rendimiento

- Habilitar aceleración GPU: `dtoverlay=vc4-kms-v3d` en `/boot/firmware/config.txt`.
- `gpu_mem=128` en Pi 4.
- Los cuatro contenedores tienen límite de 0,6 CPU y 192 MB. Con Chromium encima,
  un contenedor con fuga de memoria tumbaría el equipo entero sin esos límites.

## Presupuesto a verificar en el equipo real

| Métrica | Objetivo | Límite |
|---|---|---|
| Cuadros por segundo, sinóptico | 60 | ≥ 30 |
| CPU del navegador en régimen | < 35 % de un núcleo | 50 % |
| CPU del contenedor | < 10 % | 20 % |
| Memoria del navegador tras 24 h | < 350 MB | 500 MB |
| Ancho de banda por WebSocket | ~7 kB/s medidos | 40 kB/s |

Prueba de resistencia obligatoria: **72 horas continuas** antes de cerrar cualquier
fase. Las fugas de memoria en tableros en tiempo real no aparecen en diez minutos.
