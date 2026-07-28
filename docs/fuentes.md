# Fuentes

La interfaz usa tres familias, con degradación a fuentes presentes en Raspberry Pi OS:

| Rol | Preferida | Respaldo en la Pi |
|---|---|---|
| Rótulos y títulos | Barlow Condensed 600 | DejaVu Sans Condensed |
| Valores numéricos | IBM Plex Mono 500 | DejaVu Sans Mono |
| Texto de interfaz | Inter 400/500 | DejaVu Sans |

Las condensadas importan: entra un 30 % más de texto en 800 px sin reducir el
tamaño. La mono con cifras tabulares importa más todavía: sin ella, los dígitos
bailan cinco veces por segundo al actualizarse.

## Instalación local (la maqueta no debe depender de internet)

```bash
sudo apt install -y fonts-dejavu-extra          # respaldo, ya cubre lo esencial
# opcional, para el aspecto previsto:
mkdir -p ~/.local/share/fonts
# copiar los .ttf de Barlow Condensed, IBM Plex Mono e Inter a esa carpeta
fc-cache -f
```

**Nunca cargar fuentes desde un CDN.** La maqueta tiene que arrancar sin red.
