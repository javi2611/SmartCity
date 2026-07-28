# Migración a hardware real

La arquitectura ya está preparada. Al llegar los microcontroladores se reemplaza
**solo el motor de simulación** dentro de cada contenedor; el HMI no se toca.

```
HOY                                   MAÑANA
Engine (modelo físico) ──┐            Puente MQTT ──┐
                         ├─> WS ─> HMI              ├─> WS ─> HMI   (idéntico)
                         ┘            Engine (respaldo) ┘
```

## 1. Los ESP32 publican por MQTT

```
maqueta/agua/tel/tk101_level    QoS 1    payload: valor crudo del ADC
maqueta/agua/tel/ait401_cl2     QoS 1
maqueta/agua/cmd/mv110          QoS 1    órdenes hacia el actuador
```

Sustituir el contenedor `bus` por `eclipse-mosquitto:2` y apuntar `BUS_URL` al
broker. El protocolo de tópicos ya es compatible; el hub propio existe solo para
no arrastrar dependencias mientras todo es simulación.

## 2. Tabla de mapeo declarativa, no código

`apps/agua/mapping.yaml`

```yaml
- topic: maqueta/agua/tel/tk101_level
  tag: TK-101.LVL
  unit: "%"
  scale: [0, 4095, 0, 100]      # crudo del ADC → unidades de ingeniería
  timeout_ms: 3000              # sin dato dentro de este plazo → calidad "stale"

- topic: maqueta/agua/tel/ait401_cl2
  tag: AIT-401.CL2
  unit: mg/L
  scale: [0, 4095, 0, 4.0]
  timeout_ms: 5000
```

Agregar un sensor real es agregar una línea. No requiere recompilar nada.

## 3. Modo mixto: se migra sensor por sensor

| Situación | Qué muestra el HMI |
|---|---|
| Tag con puente y dato fresco | valor real, calidad `good` |
| Tag con puente y dato vencido | último valor **atenuado con trama diagonal**, calidad `stale` |
| Tag sin puente | valor simulado, calidad `sim` |

El indicador de la barra superior pasa de `SIM` a `MIXTO` y finalmente a `EN LÍNEA`.
La interfaz ya sabe dibujar las tres calidades: está implementado en `hmi.css`
(`[data-q="stale"]`).

## 4. Perro guardián

Si un tag real no llega dentro de su `timeout_ms`, pasa a `stale` y luego a `bad`.

**Nunca se congela el último valor bueno haciéndolo pasar por actual.** Esa es la
causa raíz de incidentes reales en sistemas de control: el operador mira un número
que lleva veinte minutos muerto y decide sobre él.

## 5. Comandos hacia el actuador

El HMI ya no asume que una orden se ejecutó: envía el comando, recibe un `ack` y
espera a que el cambio aparezca **por telemetría**. Es el patrón real de SCADA y
está implementado desde ahora, así que no hay sorpresas cuando la válvula tarde
1,8 s en cerrar de verdad.
