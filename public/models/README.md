# Модели (`/models`)

Папка расположена в `public/models/`, поэтому Vite отдаёт файлы по путям `/models/...` (как в `vite dev`, так и после `vite build`).
Все модели распространяются под лицензией **CC0 1.0 (Public Domain)** — авторы [Quaternius](https://quaternius.com) и [Kenney](https://kenney.nl) (источник: `Touhid-HZ/shooter-asset-library`).

## Персонажи и анимации (`characters/`)

| Файл | URL | Описание |
| --- | --- | --- |
| `soldier.glb` | `/models/characters/soldier.glb` | Солдат со скелетом (43 кости) и 17 встроенными анимациями |
| `enemy.glb` | `/models/characters/enemy.glb` | Боец-противник на том же скелете с теми же 17 анимациями |

### Встроенные клипы анимаций (`gltf.animations`)

Все 7 нужных анимаций уже встроены внутрь `soldier.glb` и `enemy.glb`:

- **Idle**: `Idle` (1.67 с)
- **Бег / ходьба**: `Run` (0.73 с), `Run_Gun` (0.73 с), `Run_Shoot` (0.73 с), `Walk` (1.00 с), `Walk_Shoot` (1.00 с)
- **Прыжок**: `Jump` (0.30 с), `Jump_Idle` (1.00 с), `Jump_Land` (0.43 с)
- **Стрельба**: `Idle_Shoot` (0.37 с), `Run_Shoot` (0.73 с), `Walk_Shoot` (1.00 с)
- **Получение урона**: `HitReact` (0.43 с)
- **Присед**: `Duck` (1.67 с)
- **Смерть**: `Death` (0.77 с)
- **Дополнительно**: `Punch`, `Wave`, `Yes`, `No`

> **Важно про оружие на риге:** к кости `Index1.R` внутри `soldier.glb` и `enemy.glb` уже привязаны 14 встроенных мешей оружия (`AK`, `GrenadeLauncher`, `Knife_1`, `Knife_2`, `Pistol`, `Revolver`, `Revolver_Small`, `RocketLauncher`, `ShortCannon`, `Shotgun`, `Shovel`, `SMG`, `Sniper`, `Sniper_2`). После загрузки модели скройте неиспользуемые через `child.visible = false` (или скройте все и прикрепите отдельную модель из `weapons/` к кости `Index1.R`).

## Оружие (`weapons/`)

| Категория | Файлы |
| --- | --- |
| Штурмовые винтовки | `assault_rifle_1.glb`, `assault_rifle_2.glb`, `bullpup_rifle.glb` |
| Пистолеты и револьверы | `pistol.glb`, `pistol_silenced.glb`, `revolver.glb` |
| ПП (SMG) | `smg.glb`, `uzi.glb` |
| Дробовики | `shotgun.glb`, `shotgun_sawedoff.glb` |
| Снайперские винтовки | `sniper_rifle.glb`, `sniper_heavy.glb` |
| Тяжёлое оружие | `machinegun.glb`, `rocket_launcher.glb`, `flamethrower.glb` |
| Гранаты и ближний бой | `grenade.glb`, `grenade_smoke.glb`, `knife.glb` |
| Sci-Fi оружие | `scifi_rifle.glb`, `scifi_pistol.glb`, `scifi_sniper.glb` |
| Набор в стиле солдата (14 шт.) | `toon_weapons_pack.glb` |

> **Подсказка по масштабу:** модели Kenney (`pistol_silenced`, `uzi`, `machinegun`, `rocket_launcher`, `flamethrower`, `grenade*`, `knife`) уже в реальном масштабе (~0.17–0.79 м). Модели Quaternius 50 Guns (`assault_rifle_*`, `bullpup_rifle`, `pistol`, `revolver`, `smg`, `shotgun*`, `sniper_*`) крупнее (~2–7 единиц) — уменьшайте их через `scale.setScalar(0.15)`–`0.25`.
