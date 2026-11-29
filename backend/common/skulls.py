"""Marrow's skull art library: the allowed playlist cover paths (served by the frontend from public/theme/).
Same list as frontend/src/app/core/skulls.ts — keep both in sync. A playlist without a chosen cover gets a
random one of these once, at creation (stable afterwards)."""

import random

PINS = [
    "candle-turntable", "coffee-headphones", "dancing-earbuds", "dancing", "flower-guitar", "flower-headphones",
    "gold-headphones", "headache-headphones", "headphones-rock", "hooded-headphones", "hoodie-coffee",
    "moon-guitar", "orange-headphones", "real-headphones", "red-earphones", "red-headphones", "ribcage-guitar",
    "sunglasses-headphones", "vinyl-hands", "vinyl-painting", "vinyl-skull",
]
ART = ["walkman", "boombox", "pinkskull", "skeleton"]

SKULLS: list[str] = [f"/theme/pins/{n}.webp" for n in PINS] + [f"/theme/{n}.png" for n in ART]
SKULL_SET = frozenset(SKULLS)


def random_skull() -> str:
    return random.choice(SKULLS)
