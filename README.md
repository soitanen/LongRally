# Long Rally

Топ-даун ралли на браузерном Canvas 2D: один длинный спецучасток (point-to-point, ~7 км), пейскноуты, таймер, сплиты, лучший круг, призрак лучшего заезда, редактор трасс.

## Запуск

```bash
npm install
npm run dev
```

Полезные команды:

```bash
npm run typecheck   # tsc --noEmit
npm run test        # физика/проверки
npm run build       # typecheck + vite build
npm run preview     # просмотр production-сборки
```

Запуск собранной версии (без dev-сервера): `dist/start.bat`.

## Управление

| Клавиша | Действие |
| --- | --- |
| `W` / `↑` | Газ |
| `S` / `↓` | Тормоз / задний ход |
| `A` `D` / `←` `→` | Руль |
| `Space` | Ручник |
| `C` | Сменить камеру (погоня / дальняя / капот / дашборд), угол обзора каждой настраивается в HUD |
| `V` | Вернуть машину на трассу (+5 сек) |
| `R` | Рестарт |
| `Esc` | Пауза / продолжить |
| `Enter` | Старт / продолжить / меню |
| `Tab` | Меню |
| `N` | Новый спецучасток |
| `M` | Звук вкл/выкл |

Геймпад: стики/триггеры + кнопки A/B/LB/RB.

## Рендер (Three.js)

Рендер переведён с Canvas 2D на **Three.js (WebGL)**: перспективная chase-камера, z-buffer, туман до ~900 м, hemisphere+directional свет и тени. Зависимость: `three` (runtime, принято пользователем).

Модули в `src/render3d/`:
- `meshes.ts` — terrain по heightmap, дорога с переменной шириной, деревья/препятствия через `InstancedMesh`.
- `carMesh.ts` — сборка машины из `model.json` (box/cylinder/wedge/quad/tri) и вращение колёс.
- `gravel.ts` — воксельные частицы гравия: вылетают из контакта буксующих/заблокированных колёс, подчиняются гравитации и отскакивают от рельефа.

Публичный API класса `Renderer` совпадает со старым Canvas-рендером (`setTrack`, `resetEffects`, `update`, `draw`), поэтому HUD/игровой цикл не менялись. Диагностика: `longRally.state.gravelCount`.

## Структура проекта

- `src/main.ts` — игровой цикл, загрузка трассы/машин, трафик AI.
- `src/physics.ts` — физика автомобиля, поверхность, КПП.
- `src/render3d/` — Three.js/WebGL-рендер: terrain/road mesh, деревья (instancing), машины из `model.json`, воксельный гравий из-под буксующих колёс, туман и z-buffer.
- `src/track.ts` — генерация трека, terrain/heightmap.
- `src/editor/*` — редактор трассы (спутник, точки, DEM, высоты, ширина).
- `src/custom.ts` — сохранение/импорт/экспорт трасс.
- `public/cars/*` — машины (конфиг физики + 3D-модель).
- `public/tracks/*` — bundled-трассы.
- `dist/start.bat` — запуск собранной игры (локальный static server).

## ИИ трафика и знаки финиша

- ИИ других автомобилей — универсальный (`src/ai.ts`): работает с любой машиной и трассой, не телепортируется, тормозит перед поворотами и гребнями, выходит из заноса/остановки.
- Модель выбрана синтетическими тестами (`npm test`, `tests/ai.test.ts`): 5 трасс (Лумиваара, От церкви и 3 случайные) × 3 машины = 15 заездов. Штраф **10 с за каждую секунду**, когда хотя бы 2 колеса находятся вне дороги/обочины. Победившая модель — `race`: 15/15 финишей, ~5311 с чистого времени + ~151 с штрафа.
- Запустить сравнение моделей вручную: `npx tsx scripts/tune-ai.ts`, подробности по заездам: `npx tsx scripts/ai-detail.ts race`.
- Финиш СУ обозначен знаками по правилам: жёлтый флаг за 100 м («Ходом») и красный флаг на линии финиша, по два знака с каждой стороны дороги. Сторона таблички ~70 см, знаки повёрнуты к приближающейся машине.

## Трассы

- В редакторе можно рисовать трассу по спутнику (Esri World Imagery), по изображению или **без подложки** (режим «Без снимка»: масштаб 1 м/пиксель, процедурный рельеф).
- Есть переключатель **2D / 3D**. В 3D: `WASD` — полёт, `E/C` — высота, ПКМ + движение мыши — направление взгляда, `Shift` — ускорение. Включение «Сетка DEM и сырые высоты» показывает линии рельефа и необработанные значения (без сглаживания).
- Инструменты расстановки: дом, зритель, припаркованная машина; полигоны **лес** (деревья растут) и **поле** (деревьев нет).Все это сохраняется в трассе и отображается в игре.
- Точки трассы поддерживают покрытие, высоту (`z`) и ширину сегмента (`width`).
- DEM-высоты можно подтянуть по координатам (в браузере), затем вручную поправить кистью/точками.
- Сохранение в браузере: IndexedDB. Обмен файлом: `.longrally-track.json` (формат `longrally-track-v1`).

## Машины: как редактировать

Машины лежат в `public/cars/` (одна папка = одна машина). Список машин берётся из `public/cars/manifest.json`.

Минимальный состав папки машины:

```text
public/cars/my-car/
  car.json      # физика/характеристики
  model.json    # 3D-модель (визуал)
```

`manifest.json`:

```json
{
  "cars": [
    "vaz-21053/car.json",
    "lada-kalina-rally/car.json",
    "mitsubishi-evo-x/car.json",
    "my-car/car.json"
  ]
}
```

После изменения списка машин пересобери проект (`npm run build`) или запусти через `npm run dev`.

### 1) Физика (`car.json`)

`car.json` задаёт физику и drivetrain. Пример (сокращённо):

```json
{
  "id": "vaz-21053",
  "name": "ВАЗ-21053",
  "label": "ВАЗ-21053 (RWD 1.45)",
  "drivetrain": "rwd",
  "mass": 1080,
  "wheelbase": 2.42,
  "frontAxle": 1.10,
  "rearAxle": 1.32,
  "maxSteer": 0.58,
  "gears": [3.67, 2.10, 1.36, 1.00, 0.82],
  "finalDrive": 4.1,
  "reverseRatio": 3.53,
  "tireRadius": 0.30,
  "idleRpm": 900,
  "redlineRpm": 6000,
  "efficiency": 0.88,
  "brakeForce": 13500,
  "cornerStiffnessFront": 58,
  "cornerStiffnessRear": 52,
  "handbrakeGrip": 0.42,
  "handbrakeStiffness": 0.55,
  "torqueCurve": [[800,90],[2000,130],[4200,145],[5600,120],[6200,95]],
  "engineBraking": [[800,18],[2000,30],[4000,52],[6000,72]]
}
```

Поля:
- `id` — уникальный ID (латиница/цифры/`-`), используется в сохранениях/выборе.
- `name`, `label` — название в UI.
- `mass` — масса (кг).
- `wheelbase`, `frontAxle`, `rearAxle` — база и расстояния от ЦМ до осей (м).
- `maxSteer` — максимальный угол руля (рад).
- `gears`, `finalDrive`, `reverseRatio` — передаточные числа КПП/главной/задней.
- `tireRadius` — радиус колеса (м), влияет на связь RPM/скорости.
- `idleRpm`, `redlineRpm` — обороты ХХ/отсечка.
- `efficiency` — КПД передачи силы на колёса.
- `brakeForce` — сила тормозов.
- `cornerStiffnessFront/Rear` — боковая «жёсткость» шин (влияет на поворачиваемость/занос).
- `handbrakeGrip/handbrakeStiffness` — поведение ручника.
- `torqueCurve` — массив точек `[rpm, torqueNm]` (момент двигателя).
- `engineBraking` — массив точек `[rpm, brakingNmLike]` (торможение двигателем).
- `differential` — тип дифференциала по осям: `open`, `lsd` или `welded`; `lsdStrength` (0..1) — жёсткость LSD. Пример:
  ```json
  "differential": { "front": "open", "rear": "lsd", "lsdStrength": 0.5 }
  ```
  Открытый всегда делит момент 50/50; LSD подключается только при пробуксовке колеса; сваренный жёстко связывает скорости колёс (внутреннее колесо скребёт в повороте). В комплекте: ВАЗ-21053 — открытый, Kalina Rally — LSD спереди, Evo X — LSD сзади.

Рекомендации:
- `torqueCurve` и `engineBraking` должны быть отсортированы по RPM.
- Сильно завышенные `cornerStiffness*` делают машину «прилипшей», низкие — слишком скользкой.
- Если машина не разгоняется/упирается в отсечку странно, проверь `gears/finalDrive/tireRadius/torqueCurve`.

### Физическая модель (Vehicle Fundamentals v1.5.0)

Физика переписана на спецификацию [Vehicle Fundamentals](https://vehicle-fundamentals.prototypeeverything.com/) (лицензия MIT-0). Это не готовый плагин, а рецепт: код лежит в `src/vehicle/` и адаптирован под топ-даун Canvas 2D.

Что реализовано:
- **Шины** (`src/vehicle/tire.ts`): 4 состояния колеса (holding / locked / spinning / rolling), кривые сцепления (пик при 15% проскальзывания и 6°), combined slip, friction circle, релаксация по пути скольжения, torque limit, низкоскоростное удержание.
- **Подвеска** (`src/vehicle/vehicle.ts`): «луч» вниз по `terrainHeightAt()` в точках четырёх колёс, пружина `F = max(0, k·x + c·ẋ)`, антиролл, вертикальная динамика кузова (heave), крен и дифферент. Нагрузка колеса = полная сила подвески. Есть отрыв колёс, взлёт на трамплине и приземление. `springRate`/`damperRate`/`suspensionTravel`/`mountHeight` из `car.json` теперь реально используются.
- **Привод** (`src/vehicle/drivetrain.ts`): кривая момента, 4 ветви сцепления, автопереключение по дорожной скорости, открытый/ограниченный дифференциал, торможение двигателем, мягкий лимитер.
- **Ассистенты** (`src/vehicle/assists.ts`): руль, тяга, ABS, дрейф. Ассистент только **отбирает** управление — никогда не рулит/газует/тормозит сам.
- **Фиксированный шаг 50 Гц** (`VEHICLE_STEP`): рендер остаётся на частоте кадров. Частота зашита в длины релаксации шин — не меняй её без перекалибровки.

Параметры машины выводятся из обычного `car.json` (см. выше). Старые поля `cornerStiffnessFront/Rear`, `handbrakeGrip/handbrakeStiffness` больше не используются физикой. При необходимости их можно переопределить через необязательный блок `vehicle` в `car.json`:

```json
{
  "vehicle": {
    "turningCircle": 10.4,
    "turnCenter": -1.26,
    "maxBrakeTorque": 4000,
    "maxHandbrakeTorque": 8000,
    "dragArea": 0.64,
    "speedLimit": 0,
    "assists": { "steering": 1, "traction": 0.6, "drift": 0.7, "brakes": 0.7 },
    "engine": { "maxTorque": 320, "idleRpm": 1000, "maxRpm": 7200, "engineBrakeTorque": 60, "inertia": 0.2 },
    "gearbox": { "shiftUpRpm": 6500, "shiftDownRpm": 3000, "shiftDelay": 0.4 },
    "axles": [
      { "position": 1.51, "trackWidth": 1.48, "springRate": 30672, "damperRate": 3067,
        "driveShare": 0, "limitedSlip": 0, "brakeShare": 1, "handbrakeShare": 0 },
      { "position": -1.26, "trackWidth": 1.48, "springRate": 30672, "damperRate": 3067,
        "driveShare": 1, "limitedSlip": 0.5, "brakeShare": 0.5, "handbrakeShare": 1 }
    ]
  }
}
```

Единицы: метры, секунды, Н, Н·м, кг·м²; оси локальные: **x — вперёд**, **y — вправо**, **z — вверх**. `speedLimit` в км/ч, `0` = нет ограничения.

**Сейчас все помощи выключены для экспериментов с чистой физикой**: нет стабилизации рыскания, ABS, противобуксовки, дрейф-ассиста и педальных рамп. Включить их обратно (как при калибровке тестов) можно из консоли браузера:

```js
longRally.setAssists(true)   // включить бардачки
longRally.setAssists(false)  // чистая физика (по умолчанию)
```

Пять замеров из спецификации — в `tests/vehicle.test.ts` (0–100, макс. скорость, 100–0, устойчивый круг, дрейф). Тесты явно включают помощи через `setAssistsEnabled(true)`. Запуск: `npm test`.

### 2) 3D-модель (`model.json`)

`model.json` задаёт визуальную 3D-модель (простая boxy/pixel-art 3D, без текстур). Рендер использует примитивы.

Поддерживаемые примитивы:
- `box`
- `cylinder`
- `wedge` (скошенный box)
- `quad` (4 точки)
- `tri` (3 точки)
- `mesh` (произвольная треугольная сетка одним материалом)

Система координат (локальная, относительно центра машины):
- **X** — вперёд
- **Y** — влево/вправо
- **Z** — вверх
- `z = 0` — уровень земли

Пример:

```json
{
  "version": 1,
  "name": "Mitsubishi Lancer Evolution X",
  "style": "boxy-pixel-3d",
  "dimensions": { "length": 4.51, "width": 1.81, "height": 1.48, "wheelbase": 2.65, "rideHeight": 0.2 },
  "colors": {
    "body": "#f2f2f2",
    "secondary": "#1f2937",
    "cabin": "#1a1a1a",
    "glass": "#7fb6d6",
    "trim": "#2a2f33",
    "lightFront": "#ffe9a6",
    "lightRear": "#ff4a3a",
    "wheel": "#2a2f33"
  },
  "wheels": {
    "radius": 0.33,
    "width": 0.24,
    "frontAxleX": 1.32,
    "rearAxleX": -1.33,
    "yOffset": 0.78,
    "segments": 10,
    "color": "wheel"
  },
  "parts": [
    { "name": "body", "type": "box", "center": { "x": -0.05, "y": 0, "z": 0.34 }, "size": { "x": 4.2, "y": 1.72, "z": 0.58 }, "color": "body" },
    { "name": "hood", "type": "wedge", "center": { "x": 1.25, "y": 0, "z": 0.72 }, "size": { "x": 1.3, "y": 1.62, "z": 0.2 }, "taper": { "axis": "x", "side": "top", "amount": 0.45 }, "color": "body" },
    { "name": "cabin", "type": "box", "center": { "x": -0.45, "y": 0, "z": 0.92 }, "size": { "x": 1.55, "y": 1.35, "z": 0.58 }, "color": "cabin", "topColor": "glass" },
    { "name": "headlight-l", "type": "quad", "points": [ { "x": 2.12, "y": -0.62, "z": 0.56 }, { "x": 2.12, "y": -0.3, "z": 0.56 }, { "x": 2.04, "y": -0.3, "z": 0.44 }, { "x": 2.04, "y": -0.62, "z": 0.44 } ], "color": "lightFront", "doubleSided": true }
  ]
}
```

Параметры примитивов:
- `box`: `center:{x,y,z}`, `size:{x,y,z}`, `color`, опционально `topColor`
- `cylinder`: `center`, `radius`, `length`, `axis` (`x|y|z`), `segments` (6..16), `color`
- `wedge`: как `box` + `taper:{axis:"x"|"y", side:"top"|"bottom"|"front"|"rear", amount:0..1}`
- `quad`: `points:[p1,p2,p3,p4]`, `color`, `doubleSided`
- `tri`: `points:[p1,p2,p3]`, `color`, `doubleSided`
- `mesh`: `vertices:[{x,y,z},...]`, `triangles:[[i,j,k],...]`, `color`. Все треугольники одного `mesh` рисуются одним материалом/одним draw call. Удобно для кузовной оболочки сложной формы; колёса всё равно задаются через `wheels`.

Практика:
- Для колёс используй `wheels` (цилиндры с сегментами 8–10 выглядят «пиксельно», но не квадратами).
- Для простой формы достаточно 8–14 примитивов; для узнаваемого кузова лучше собрать `mesh` из `quad/tri`-секций.
- Лучше использовать выпуклые `quad/tri` без самопересечений.

### Редактор полигонов

Для ручной раскраски модели есть `model-editor.html`. Запуск:

```text
http://localhost:5173/model-editor.html
```

или `dist/model-editor.html` при запуске собранной игры. В редакторе:

- ЛКМ — покрасить полигон выбранным цветом;
- перетаскивание — вращение, колесо — зум;
- `Ctrl+Z` — отменить последнюю покраску;
- «Скачать model.json» — получить готовый `model.json` и заменить им `public/cars/lada-kalina-rally/model.json`;
- после замены пересобрать `dist` или запустить через `npm run dev`.

Цвета берутся из палитры модели; можно задать произвольный цвет. Новые цвета сохраняются в `colors` как `custom_<hex>`.

### 3) Если модель не загрузилась

- Игра грузит машины по HTTP из `public/cars/` (через `manifest.json`). При запуске через `file://` используется встроенный fallback.
- Для запуска из `dist/start.bat` изменения в `public/` не попадут в `dist` автоматически — нужен `npm run build` (или ручное копирование в `dist/`).
