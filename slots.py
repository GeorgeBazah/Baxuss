"""
مولد أرقام عشوائي ومحرك لعبة سلوتس كلاسيكية.

- 5 بكرات × 3 صفوف، 20 خط ربح ثابت.
- اختيار موضع التوقف لكل بكرة عبر RNG آمن تشفيرياً (secrets.SystemRandom).
- رمز WILD يحل محل أي رمز عادي.
- رموز WILD_X2 و WILD_X3 تحل محل أي رمز وتضاعف ربح الخط
  (المضاعفات على نفس الخط تُضرب ببعضها: x2 و x3 = x6).

الاستخدام:
    python slots.py                     # دورة واحدة برهان 1 لكل خط
    python slots.py --bet 0.5 --spins 5
    python slots.py --simulate 1000000  # حساب نسبة العائد (RTP) التقريبية
"""

from __future__ import annotations

import argparse
import random
import secrets
from dataclasses import dataclass, field

# ---------------------------------------------------------------------------
# الرموز
# ---------------------------------------------------------------------------
CHERRY, LEMON, ORANGE, PLUM, BELL, BAR, SEVEN = (
    "CHERRY", "LEMON", "ORANGE", "PLUM", "BELL", "BAR", "SEVEN",
)
WILD, WILD_X2, WILD_X3 = "WILD", "WILD_X2", "WILD_X3"

# مضاعف كل وايلد (الوايلد العادي = 1)
WILD_MULTIPLIERS = {WILD: 1, WILD_X2: 2, WILD_X3: 3}
WILDS = frozenset(WILD_MULTIPLIERS)

# جدول الدفع: الرمز -> {عدد التطابقات: مضاعف رهان الخط}
PAYTABLE: dict[str, dict[int, float]] = {
    CHERRY: {3: 2, 4: 5, 5: 20},
    LEMON:  {3: 2, 4: 5, 5: 20},
    ORANGE: {3: 3, 4: 8, 5: 30},
    PLUM:   {3: 3, 4: 8, 5: 30},
    BELL:   {3: 5, 4: 20, 5: 60},
    BAR:    {3: 10, 4: 40, 5: 150},
    SEVEN:  {3: 20, 4: 100, 5: 400},
    WILD:   {3: 40, 4: 200, 5: 1000},  # خط كامل من الوايلد
}

# أوزان الرموز على كل بكرة (تُبنى منها شرائط البكرات التقليدية)
REEL_WEIGHTS: list[dict[str, int]] = [
    {CHERRY: 9, LEMON: 9, ORANGE: 8, PLUM: 8, BELL: 6, BAR: 4, SEVEN: 2, WILD: 2, WILD_X2: 1, WILD_X3: 0},
    {CHERRY: 9, LEMON: 9, ORANGE: 8, PLUM: 8, BELL: 6, BAR: 4, SEVEN: 2, WILD: 2, WILD_X2: 1, WILD_X3: 1},
    {CHERRY: 9, LEMON: 9, ORANGE: 8, PLUM: 8, BELL: 6, BAR: 4, SEVEN: 2, WILD: 2, WILD_X2: 1, WILD_X3: 1},
    {CHERRY: 9, LEMON: 9, ORANGE: 8, PLUM: 8, BELL: 6, BAR: 4, SEVEN: 2, WILD: 2, WILD_X2: 1, WILD_X3: 1},
    {CHERRY: 9, LEMON: 9, ORANGE: 8, PLUM: 8, BELL: 6, BAR: 4, SEVEN: 2, WILD: 1, WILD_X2: 1, WILD_X3: 0},
]

ROWS = 3
REELS = 5

# 20 خط ربح كلاسيكي: كل خط = رقم الصف (0 أعلى، 1 وسط، 2 أسفل) لكل بكرة
PAYLINES: list[tuple[int, ...]] = [
    (1, 1, 1, 1, 1), (0, 0, 0, 0, 0), (2, 2, 2, 2, 2),
    (0, 1, 2, 1, 0), (2, 1, 0, 1, 2),
    (0, 0, 1, 2, 2), (2, 2, 1, 0, 0),
    (1, 0, 0, 0, 1), (1, 2, 2, 2, 1),
    (0, 1, 1, 1, 0), (2, 1, 1, 1, 2),
    (1, 0, 1, 2, 1), (1, 2, 1, 0, 1),
    (0, 1, 0, 1, 0), (2, 1, 2, 1, 2),
    (1, 1, 0, 1, 1), (1, 1, 2, 1, 1),
    (0, 2, 0, 2, 0), (2, 0, 2, 0, 2),
    (0, 2, 2, 2, 0),
]

MIN_MATCH = 3


# ---------------------------------------------------------------------------
# مولد الأرقام العشوائية
# ---------------------------------------------------------------------------
class SlotRNG:
    """RNG آمن تشفيرياً افتراضياً. تمرير seed يجعله حتمياً (للاختبار فقط)."""

    def __init__(self, seed: int | None = None):
        self._rng = random.Random(seed) if seed is not None else secrets.SystemRandom()

    def randbelow(self, n: int) -> int:
        """عدد صحيح موزع بانتظام في [0, n) بدون انحياز (modulo bias)."""
        if n <= 0:
            raise ValueError("n must be positive")
        return self._rng.randrange(n)


def build_strip(weights: dict[str, int], rng: random.Random) -> list[str]:
    """يبني شريط بكرة ثابتاً ومخلوطاً من الأوزان (يُبنى مرة واحدة عند الإعداد)."""
    strip = [sym for sym, w in weights.items() for _ in range(w)]
    rng.shuffle(strip)
    return strip


# شرائط ثابتة (خلط حتمي ليبقى التصميم/الـRTP قابلاً للتدقيق)
REEL_STRIPS: list[list[str]] = [
    build_strip(w, random.Random(1000 + i)) for i, w in enumerate(REEL_WEIGHTS)
]


# ---------------------------------------------------------------------------
# النتائج
# ---------------------------------------------------------------------------
@dataclass
class LineWin:
    line: int           # رقم الخط (يبدأ من 1)
    symbol: str
    count: int
    multiplier: int
    payout: float


@dataclass
class SpinResult:
    stops: list[int]
    grid: list[list[str]]                 # grid[row][reel]
    bet_per_line: float
    total_bet: float
    wins: list[LineWin] = field(default_factory=list)

    @property
    def total_win(self) -> float:
        return sum(w.payout for w in self.wins)


# ---------------------------------------------------------------------------
# تقييم الخطوط
# ---------------------------------------------------------------------------
def evaluate_line(symbols: list[str]) -> tuple[str, int, int, float] | None:
    """
    يقيّم خطاً واحداً من اليسار لليمين.
    يُرجع (الرمز، العدد، المضاعف، مضاعف الدفع الأساسي) أو None.
    يختار الأفضل بين: الرمز العادي مع الوايلد البديل، أو خط وايلد خالص.
    """
    # 1) خط وايلد خالص (أي نوع وايلد)
    wild_run = 0
    for s in symbols:
        if s in WILDS:
            wild_run += 1
        else:
            break

    best: tuple[str, int, int, float] | None = None

    def mult_of(run: list[str]) -> int:
        m = 1
        for s in run:
            m *= WILD_MULTIPLIERS.get(s, 1)
        return m

    if wild_run >= MIN_MATCH:
        pay = PAYTABLE[WILD].get(wild_run, 0)
        m = mult_of(symbols[:wild_run])
        best = (WILD, wild_run, m, pay * m)

    # 2) أول رمز عادي، والوايلد يحل محله
    target = next((s for s in symbols if s not in WILDS), None)
    if target is not None:
        count = 0
        for s in symbols:
            if s == target or s in WILDS:
                count += 1
            else:
                break
        if count >= MIN_MATCH:
            pay = PAYTABLE[target].get(count, 0)
            m = mult_of(symbols[:count])
            total = pay * m
            if best is None or total > best[3]:
                best = (target, count, m, total)

    return best


# ---------------------------------------------------------------------------
# المحرك
# ---------------------------------------------------------------------------
class SlotMachine:
    def __init__(self, rng: SlotRNG | None = None, max_win_x: float = 5000):
        self.rng = rng or SlotRNG()
        self.max_win_x = max_win_x  # سقف الربح كمضاعف للرهان الكلي

    def spin(self, bet_per_line: float = 1.0) -> SpinResult:
        if bet_per_line <= 0:
            raise ValueError("bet must be positive")

        # RNG: موضع توقف مستقل لكل بكرة
        stops = [self.rng.randbelow(len(strip)) for strip in REEL_STRIPS]

        grid = [
            [REEL_STRIPS[r][(stops[r] + row) % len(REEL_STRIPS[r])] for r in range(REELS)]
            for row in range(ROWS)
        ]

        total_bet = bet_per_line * len(PAYLINES)
        result = SpinResult(stops, grid, bet_per_line, total_bet)

        for idx, line in enumerate(PAYLINES, start=1):
            symbols = [grid[row][reel] for reel, row in enumerate(line)]
            ev = evaluate_line(symbols)
            if ev:
                sym, count, mult, base_x = ev
                result.wins.append(LineWin(idx, sym, count, mult, round(base_x * bet_per_line, 2)))

        # تطبيق سقف الربح
        cap = self.max_win_x * total_bet
        if result.total_win > cap:
            scale = cap / result.total_win
            for w in result.wins:
                w.payout = round(w.payout * scale, 2)

        return result


# ---------------------------------------------------------------------------
# أدوات العرض والمحاكاة
# ---------------------------------------------------------------------------
SHORT = {
    CHERRY: "🍒", LEMON: "🍋", ORANGE: "🍊", PLUM: "🍇", BELL: "🔔",
    BAR: "BAR", SEVEN: "7️⃣", WILD: "W", WILD_X2: "Wx2", WILD_X3: "Wx3",
}


def render(result: SpinResult) -> str:
    lines = [" | ".join(f"{SHORT[s]:^4}" for s in row) for row in result.grid]
    out = ["\n".join(lines), f"الرهان: {result.total_bet:g}"]
    for w in result.wins:
        m = f" ×{w.multiplier}" if w.multiplier > 1 else ""
        out.append(f"  خط {w.line}: {w.count} × {w.symbol}{m} = {w.payout:g}")
    out.append(f"إجمالي الربح: {result.total_win:g}")
    return "\n".join(out)


def simulate(n: int, seed: int | None = None) -> dict[str, float]:
    machine = SlotMachine(SlotRNG(seed))
    bet = won = hits = 0.0
    for _ in range(n):
        r = machine.spin(1.0)
        bet += r.total_bet
        won += r.total_win
        hits += 1 if r.wins else 0
    return {"spins": n, "rtp": won / bet, "hit_rate": hits / n}


def main() -> None:
    p = argparse.ArgumentParser(description="Classic slots RNG")
    p.add_argument("--bet", type=float, default=1.0, help="الرهان لكل خط")
    p.add_argument("--spins", type=int, default=1)
    p.add_argument("--simulate", type=int, default=0, help="عدد الدورات لحساب RTP")
    p.add_argument("--seed", type=int, default=None, help="للاختبار فقط")
    a = p.parse_args()

    if a.simulate:
        s = simulate(a.simulate, a.seed)
        print(f"دورات: {s['spins']:,}  RTP: {s['rtp']:.2%}  نسبة الفوز: {s['hit_rate']:.2%}")
        return

    machine = SlotMachine(SlotRNG(a.seed))
    for _ in range(a.spins):
        print(render(machine.spin(a.bet)))
        print("-" * 32)


if __name__ == "__main__":
    main()
