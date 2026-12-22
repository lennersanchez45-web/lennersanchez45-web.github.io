# American Simulator · Nicaragua

Juego de conducción en el navegador sobre el **mapa grande de Nicaragua**
(217 lugares), hecho con **Babylon.js**. Empieza siempre en Managua.

## Jugar

https://lennersanchez45-web.github.io/american-simulator.html

## Qué trae

- Terreno real de todo Nicaragua con color por altura y zona (seco al oeste,
  verde al este/norte, roca en altura, arena en costa, parcelas), rutas
  largas con hombro de grava y reflectores, agua animada y 217 lugares.
- Todo el contenido urbano del mapa original/completo, cargado por cercanía:
  5.971 teselas locales z14 con calles, edificios OpenStreetMap y landuse
  alrededor de los 217 lugares, más las 292.528 huellas de edificios de
  Microsoft en 184 teselas. OSM y Microsoft se unen sin duplicar la misma
  casa. Internet (OpenFreeMap) solo respalda fuera de la cobertura local.
  Celdas de 500 m con LOD: cerca, polígono exacto con zócalo, ventanas,
  toldos y tanques; lejos, la misma casa simplificada hasta acercarse.
  Árboles de dos PNG cruzados derechos fuera de la calzada, postes,
  farolas, señalización y objetos de los Sitios del mapa original.
- Identidad por ciudad: Árboles de la Vida y Catedral Vieja en Managua,
  catedral amarilla en Granada, catedral blanca en León, murales y Estadio
  Independencia en Estelí, mercado de artesanías en Masaya, Peña de la Cruz
  y café en Jinotega/Matagalpa, muelles y pangas en Bluefields, San Juan
  del Sur, San Carlos, El Rama y Corinto, Cristo en San Juan, faro en
  Boaco, toro ganadero en Juigalpa, rosquillas en Somoto, fortaleza en
  San Carlos, y rótulo verde de bienvenida con el nombre de cada ciudad.
- Camiones grandes del GLB: rastra con remolque articulado, bus grande,
  camión caja grande y camión caja.
- Física de camión: masa por vehículo (la rastra cargada acelera y frena
  más lento), motor con 6 engranajes, freno según peso, gravedad en
  pendiente, agarre distinto en carretera/tierra/agua, derrape con freno
  de mano, colisiones que deslizan a lo largo de la pared, remolque con
  límite anti-tijera y suspensión con cabeceo/balanceo.
- Controles en horizontal (botón ⛶ pantalla completa): volante que se agarra
  y gira y vuelve solo al centro, flechas o deslizable a elegir en el menú,
  pedales analógicos (tocar más arriba = más fuerza), zoom de cámara ＋/－,
  cámara arriba/abajo ▲/▼, dar vuelta la vista 🔄, arrastrar la pantalla
  para mirar alrededor y pellizcar para zoom. Minimapa local centrado en el
  camión con zoom ＋/－ y flecha al destino; mapa grande con zoom, arrastre,
  pellizco y destino tocable. Entregas, combustible, daño, dinero y guardado.
- Calidad adaptativa: si el teléfono va lento, baja la resolución sola.

## Correr local

```bash
npm install
npm run dev
```

Compilar: `npm run build` (genera `dist/`).

Los assets binarios viajan codificados como texto (`.b64.txt`) en `public/`
para poder subirlos por la API de GitHub; el juego los decodifica al cargar.
`repack.py` regenera los camiones desde el GLB original.
`tools/generar-datos-urbanos.py` regenera los paquetes de calles/casas y
las huellas desde el ZIP del mapa completo.

## Créditos

- Camiones: «Source Engine Vehicles» de Leafia dev., licencia CC-BY-4.0.
- Datos del mapa: © OpenStreetMap contributors, teselas OpenFreeMap,
  huellas de edificios de Microsoft y relieve AWS Terrain.
