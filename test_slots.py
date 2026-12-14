import unittest

from slots import (
    BAR, BELL, CHERRY, LEMON, SEVEN, WILD, WILD_X2, WILD_X3,
    PAYTABLE, SlotMachine, SlotRNG, evaluate_line,
)


class TestEvaluateLine(unittest.TestCase):
    def test_no_win(self):
        self.assertIsNone(evaluate_line([CHERRY, LEMON, CHERRY, LEMON, CHERRY]))

    def test_three_of_kind(self):
        self.assertEqual(evaluate_line([BELL, BELL, BELL, BAR, BAR]),
                         (BELL, 3, 1, PAYTABLE[BELL][3]))

    def test_wild_substitutes(self):
        self.assertEqual(evaluate_line([SEVEN, WILD, SEVEN, SEVEN, BAR]),
                         (SEVEN, 4, 1, PAYTABLE[SEVEN][4]))

    def test_leading_wild(self):
        self.assertEqual(evaluate_line([WILD, BAR, BAR, CHERRY, CHERRY]),
                         (BAR, 3, 1, PAYTABLE[BAR][3]))

    def test_multiplier_wild(self):
        self.assertEqual(evaluate_line([BELL, WILD_X2, BELL, LEMON, LEMON]),
                         (BELL, 3, 2, PAYTABLE[BELL][3] * 2))

    def test_multipliers_stack(self):
        self.assertEqual(evaluate_line([BAR, WILD_X2, WILD_X3, BAR, CHERRY]),
                         (BAR, 4, 6, PAYTABLE[BAR][4] * 6))

    def test_pure_wild_line_beats_low_symbol(self):
        sym, count, mult, pay = evaluate_line([WILD, WILD, WILD, CHERRY, LEMON])
        self.assertEqual((sym, count), (WILD, 3))
        self.assertEqual(pay, PAYTABLE[WILD][3])

    def test_multiplier_outside_win_ignored(self):
        self.assertEqual(evaluate_line([BELL, BELL, BELL, LEMON, WILD_X3]),
                         (BELL, 3, 1, PAYTABLE[BELL][3]))


class TestMachine(unittest.TestCase):
    def test_deterministic_with_seed(self):
        a = SlotMachine(SlotRNG(42)).spin()
        b = SlotMachine(SlotRNG(42)).spin()
        self.assertEqual(a.stops, b.stops)

    def test_grid_shape_and_bet(self):
        r = SlotMachine().spin(0.5)
        self.assertEqual(len(r.grid), 3)
        self.assertTrue(all(len(row) == 5 for row in r.grid))
        self.assertEqual(r.total_bet, 10)


if __name__ == "__main__":
    unittest.main()
