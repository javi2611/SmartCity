# Maqueta de Infraestructura Crítica

<p align="center">
  <img src="assets/hero-dashboard.svg" alt="Animación de la maqueta de infraestructura crítica" width="100%" />
</p>

Esta aplicación es una maqueta interactiva de simulación para entornos de infraestructura crítica, diseñada para mostrar cómo se vería un centro de operaciones o sala de control con cuatro sistemas industriales coordinados: eléctrico, gas, agua potable y telecomunicaciones.

El proyecto combina simulación dinámica, interfaz web táctil, comunicación en tiempo real y un mecanismo de parada de emergencia global. Está pensado para demostraciones, formación, validación de interfaces operativas y como base para futuras integraciones con hardware real.

---

## ¿Qué es esta app?

Es una plataforma de simulación operativa que reproduce el comportamiento de varios procesos industriales en tiempo real. Cada sistema tiene su propio tablero HMI, su propio motor de simulación y su propia interfaz web, pero todos comparten un bus de eventos central para coordinar alarmas, estados globales y la parada de emergencia.

La propuesta principal es mostrar cómo se comporta una infraestructura crítica en condiciones normales y anormales, con:

- simulación de procesos físicos,
- visualización en tiempo real,
- eventos y alarmas,
- escenarios de falla,
- parada de emergencia distribuida,
- despliegue simple con Docker.

---

## Objetivo del proyecto

El objetivo de esta maqueta es servir como una base funcional para:

- demostrar operaciones de supervisión y control,
- entrenar operadores en la lectura de interfaces SCADA-like,
- validar conceptos de diseño HMI,
- preparar una transición futura hacia telemetría real desde microcontroladores o equipos industriales.

---

## Funcionalidades principales

### 1. Cuatro sistemas simulados

La app incluye cuatro módulos operativos independientes:

- Eléctrico
- Gas
- Agua potable
- Telecomunicaciones

Cada uno tiene:

- un modelo de simulación propio,
- un servidor WebSocket interno,
- una interfaz HMI web,
- una vista de alarmas y tendencias.

### 2. Simulación en tiempo real

Los modelos no dependen de números aleatorios arbitrarios. Están construidos con dinámica de proceso, retardo, inercia y reglas de operación que hacen que el comportamiento sea más realista.

### 3. Escenarios de falla

Cada sistema permite alternar entre varios escenarios operativos, por ejemplo:

- normal,
- pérdida de generación,
- fuga,
- sobrepresión,
- turbidez extrema,
- interferencia,
- caída de enlace,
- entre otros.

### 4. Parada de emergencia global

La aplicación implementa una parada de emergencia compartida por todos los sistemas. Al activarla, los módulos responden de forma coordinada y entran en una secuencia de seguridad controlada.

### 5. Despliegue con Docker

El proyecto está preparado para ejecutarse con Docker Compose, lo que facilita su arranque y replicabilidad en distintos entornos.

---

## Arquitectura

La solución está organizada en varios componentes:

- Bus de eventos central: coordina comunicación y retención de mensajes.
- Módulos de simulación: cada sistema tiene su propio motor lógico.
- Servidores WebSocket: entregan telemetría a la interfaz.
- HMI web: vista operativa para cada tablero.
- Lanzador: vista general que reúne los cuatro tableros.

### Componentes principales

- services/bus: hub pub/sub con retención de eventos
- apps/<sistema>: simulador + frontend del sistema
- packages/: librerías compartidas para protocolo, simulación, UI y lógica común
- launcher/: interfaz general del conjunto
- infra/: Dockerfiles y soporte para despliegue

---

## Tecnologías usadas

- Node.js 22
- JavaScript/ES modules
- WebSocket
- Docker
- Docker Compose
- HTML/CSS/JS para las interfaces

---

## Requisitos

Para ejecutar la app con Docker necesitas:

- Docker instalado
- Docker Compose disponible
- acceso a red para bajar la imagen base de Node (la primera vez)

---

## Inicio rápido con Docker

Desde la carpeta del proyecto:

```bash
cd maqueta-infra
docker compose up -d --build
```

Una vez levantado, las interfaces estarán disponibles en:

- Lanzador: http://localhost:8080
- Eléctrico: http://localhost:8081
- Gas: http://localhost:8082
- Agua: http://localhost:8083
- Telecom: http://localhost:8084

---

## Ejecución en modo desarrollo

Si prefieres correr los servicios sin Docker, puedes iniciar los componentes manualmente con Node.

Ejemplo básico:

```bash
node services/bus/server.js
```

Y luego levantar uno de los módulos, por ejemplo:

```bash
PORT=8083 BUS_URL=ws://localhost:9001 node apps/agua/index.js
```

---

## Uso de la interfaz

La interfaz está diseñada para operar de forma visual y táctil. Algunas características importantes:

- cambiar entre vistas: sinóptico, tendencias y alarmas,
- activar escenarios con teclas del teclado (generalmente del 1 al 5),
- revisar alarmas y estados,
- disparar parada de emergencia por interacción específica,
- observar la evolución del proceso en tiempo real.

---

## Verificación del sistema

El proyecto incluye un script de verificación que valida la interacción entre los componentes:

```bash
node scripts/verificar.mjs
```

Este script comprueba el funcionamiento de la telemetría, el bus de eventos y la respuesta de emergencia.

---

## Estructura del proyecto

```text
maqueta-infra/
├── apps/
│   ├── agua/
│   ├── electrico/
│   ├── gas/
│   └── telecom/
├── infra/
├── launcher/
├── packages/
├── scripts/
├── services/
├── docker-compose.yml
├── package.json
└── README.md
```

---

## Consideraciones de diseño

El proyecto está enfocado en un uso operativo realista. Algunos principios que guiaron su diseño:

- separación entre simulación y presentación,
- comunicación en tiempo real por WebSocket,
- lógica compartida para evitar duplicación,
- diseño visual consistente entre todos los tableros,
- comportamiento de alarmas y estado compatible con entornos industriales.

---

## Preparación para Raspberry Pi

La maqueta está preparada para ser desplegada en un entorno tipo kiosco sobre Raspberry Pi. Para llevarla a hardware real, conviene revisar la documentación en la carpeta docs, especialmente los archivos relacionados con:

- Raspberry Pi,
- kiosco,
- fuentes,
- migración a hardware real.

Para despliegues en Raspberry Pi, suele recomendarse construir imágenes orientadas a ARM64.

---

## Notas importantes

- No requiere un proceso de compilación previo.
- No usa dependencias externas complejas para el funcionamiento base.
- Está pensado para ser una maqueta visual y funcional, no una aplicación de producción completa.

---

## Resumen

Esta app es una maqueta de infraestructura crítica que simulate la operación de varios sistemas industriales en una sola interfaz operativa. Combina simulación, visualización en tiempo real, telecomando de eventos y un diseño orientado a control y supervisión, con foco en demostración, formación y preparación para futuras integraciones reales.

