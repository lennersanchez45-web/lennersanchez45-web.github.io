# American Simulator · Nicaragua

Juego de conducción en el navegador sobre el **mapa grande de Nicaragua**
(217 lugares), hecho con **Babylon.js**. Empieza siempre en Managua.

## Jugar

https://lennersanchez45-web.github.io/american-simulator.html

## Qué trae

- Terreno real de todo Nicaragua, rutas largas, agua animada y 217 lugares.
- Calles, edificios, árboles cruzados, postes y señalización reales de
  OpenStreetMap que cargan alrededor del camión mientras manejás.
- Camiones grandes: rastra con remolque articulado, bus grande, camión caja
  grande y camión caja.
- Física arcade con agarre/derrape, controles táctiles y teclado, cámaras,
  minimapa, mapa grande con destino tocable, entregas, combustible, daño,
  dinero y guardado local.

## Correr local

```bash
npm install
npm run dev
```

Compilar: `npm run build` (genera `dist/`).

Los assets binarios viajan codificados como texto (`.b64.txt`) en `public/`
para poder subirlos por la API de GitHub; el juego los decodifica al cargar.
`repack.py` regenera los camiones desde el GLB original.

## Créditos

- Camiones: «Source Engine Vehicles» de Leafia dev., licencia CC-BY-4.0.
- Datos del mapa: © OpenStreetMap contributors, teselas OpenFreeMap,
  huellas de edificios de Microsoft y relieve AWS Terrain.
