from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

TEST_DIRECTORY = tempfile.TemporaryDirectory()
os.environ["FOOD_LOG_DB"] = str(Path(TEST_DIRECTORY.name) / "test.db")

import app


class GoodPlateTests(unittest.TestCase):
    def setUp(self) -> None:
        app.init_database()
        with app.database() as connection:
            connection.execute("DELETE FROM food_entries")
            connection.execute("DELETE FROM reviews")

    def add_entry(self, date="2026-12-20", time="08:30", description="Eggs and toast"):
        timestamp = app.utc_now()
        with app.database() as connection:
            cursor = connection.execute(
                """
                INSERT INTO food_entries (
                    entry_date, eaten_time, meal, description, created_at, updated_at
                ) VALUES (?, ?, 'breakfast', ?, ?, ?)
                """,
                (date, time, description, timestamp, timestamp),
            )
            return cursor.lastrowid

    def test_entry_round_trip_and_fingerprint_changes(self) -> None:
        self.add_entry(description="Greek yogurt and berries")
        payload = app.day_payload("2026-12-20")
        self.assertEqual(len(payload["entries"]), 1)
        self.assertEqual(payload["entries"][0]["description"], "Greek yogurt and berries")
        first = app.entry_fingerprint(payload["entries"])

        with app.database() as connection:
            connection.execute(
                "UPDATE food_entries SET description = ? WHERE id = ?",
                ("Greek yogurt, berries, and walnuts", payload["entries"][0]["id"]),
            )
        second = app.entry_fingerprint(app.day_payload("2026-12-20")["entries"])
        self.assertNotEqual(first, second)

    def test_day_is_isolated_by_date(self) -> None:
        self.add_entry(date="2026-12-20")
        self.add_entry(date="2026-12-19", description="Soup and salad")
        self.assertEqual(len(app.day_payload("2026-12-20")["entries"]), 1)
        self.assertEqual(len(app.day_payload("2026-12-19")["entries"]), 1)

    def test_all_day_recap_does_not_need_a_fake_mealtime(self) -> None:
        timestamp = app.utc_now()
        with app.database() as connection:
            connection.execute(
                """
                INSERT INTO food_entries (
                    entry_date, eaten_time, meal, all_day, description,
                    created_at, updated_at
                ) VALUES ('2026-12-20', '00:00', 'other', 1, ?, ?, ?)
                """,
                ("Breakfast: eggs\nLunch: salad\nDinner: salmon", timestamp, timestamp),
            )
        entry = app.day_payload("2026-12-20")["entries"][0]
        self.assertTrue(entry["all_day"])
        self.assertIsNone(entry["time"])
        self.assertEqual(entry["meal"], "all_day")

        model_entry = app.food_log_for("2026-12-20", [entry])["entries"][0]
        self.assertTrue(model_entry["all_day"])
        self.assertNotIn("time", model_entry)
        self.assertNotIn("meal", model_entry)

        self.assertEqual(
            app.entry_schedule({"all_day": True}), ("00:00", "other", True)
        )
        self.assertEqual(
            app.entry_schedule({}, entry),
            ("00:00", "other", True),
        )

    def test_validation_rejects_bad_values(self) -> None:
        with self.assertRaises(app.ApiError):
            app.require_date("12/20/2026")
        with self.assertRaises(app.ApiError):
            app.require_date("2026-02-30")
        with self.assertRaises(app.ApiError):
            app.require_time("25:00")
        with self.assertRaises(app.ApiError):
            app.require_meal("brunch")
        with self.assertRaises(app.ApiError):
            app.require_description("   ")

    def test_model_json_accepts_plain_or_fenced_json(self) -> None:
        expected = {"verdict": "good"}
        self.assertEqual(app.model_json(json.dumps(expected)), expected)
        self.assertEqual(app.model_json('```json\n{"verdict":"good"}\n```'), expected)
        self.assertEqual(app.model_json('Result: {"verdict":"good"}'), expected)

    def test_normalize_advice_limits_and_validates(self) -> None:
        advice = app.normalize_advice(
            {
                "verdict": "good",
                "headline": "A balanced start",
                "summary": "There were helpful choices and room to adjust.",
                "wins": ["Protein at breakfast", "A meatless lunch"],
                "watchouts": ["Sweetened coffee"],
                "next_steps": ["Choose an unsweetened drink"],
                "carb_note": "The exact amount is uncertain.",
            }
        )
        self.assertNotIn("verdict", advice)
        self.assertEqual(len(advice["wins"]), 2)
        with self.assertRaises(ValueError):
            app.normalize_advice({"headline": "Missing summary"})

    def test_jev_decision_uses_good_plate_knowledge(self) -> None:
        response = {
            "model": "typesafe/jev-1.14-test",
            "answers": {
                "day_assessment": {
                    "choice": "mixed",
                    "confidence": 0.6,
                    "probabilities": {
                        "good": 0.3,
                        "mixed": 0.6,
                        "needs_attention": 0.1,
                    },
                }
            },
        }
        entries = [
            {
                "time": "08:30",
                "meal": "breakfast",
                "description": "Eggs and toast",
            }
        ]
        with mock.patch.object(app, "post_json", return_value=response) as post:
            result = app.request_jev_decision("2026-12-20", entries)
        request_body = post.call_args.args[1]
        question = request_body["questions"]["day_assessment"]
        self.assertEqual(question["criteria"], app.KNOWLEDGE["verdicts"])
        self.assertIn("Good Plate principles", question["instructions"])
        self.assertEqual(request_body["model"], app.JEV_MODEL)
        self.assertEqual(result["verdict"], "mixed")
        self.assertEqual(
            result["decision"]["knowledge_version"], app.KNOWLEDGE["version"]
        )

    def test_advice_cannot_override_jev_verdict(self) -> None:
        response = {
            "choices": [
                {
                    "message": {
                        "content": json.dumps(
                            {
                                "verdict": "good",
                                "headline": "A thoughtful day",
                                "summary": "Here is advice consistent with Jev.",
                            }
                        )
                    }
                }
            ]
        }
        entries = [
            {
                "time": "08:30",
                "meal": "breakfast",
                "description": "Eggs and toast",
            }
        ]
        with mock.patch.object(app, "post_json", return_value=response) as post:
            advice = app.request_advice("2026-12-20", entries, "needs_attention")
        self.assertNotIn("verdict", advice)
        prompt = post.call_args.args[1]["messages"][1]["content"]
        self.assertIn("needs_attention", prompt)

    def test_review_pipeline_keeps_decision_and_advice_separate(self) -> None:
        decision = {
            "verdict": "needs_attention",
            "decision": {"model": "typesafe/jev-1.14-test"},
        }
        advice = {
            "headline": "A few changes could help",
            "summary": "The model explains Jev's assessment.",
            "wins": [],
            "watchouts": ["Sweet drinks"],
            "next_steps": ["Choose water"],
            "carb_note": "Portions are uncertain.",
        }
        with (
            mock.patch.object(app, "request_jev_decision", return_value=decision),
            mock.patch.object(app, "request_advice", return_value=advice) as advise,
        ):
            review = app.request_review("2026-12-20", [])
        self.assertEqual(review["verdict"], "needs_attention")
        self.assertEqual(review["headline"], "A few changes could help")
        advise.assert_called_once_with("2026-12-20", [], "needs_attention")

    def test_review_is_persisted_and_marked_stale_after_edit(self) -> None:
        entry_id = self.add_entry()
        generated = {
            "verdict": "mixed",
            "headline": "A thoughtful day",
            "summary": "This log has a helpful balance of foods.",
            "wins": ["Protein at breakfast"],
            "watchouts": ["Sweetened coffee"],
            "next_steps": ["Keep portions visible"],
            "carb_note": "Carbohydrate quantity is uncertain.",
            "decision": {
                "model": "typesafe/jev-1.14-test",
                "knowledge_name": "Good Plate nutrition guide",
                "knowledge_version": app.KNOWLEDGE["version"],
            },
        }
        with mock.patch.object(app, "request_review", return_value=generated):
            created = app.create_review("2026-12-20")
        self.assertEqual(created["entry_count"], 1)
        self.assertEqual(created["verdict"], "mixed")
        self.assertEqual(created["decision"]["model"], "typesafe/jev-1.14-test")
        self.assertEqual(created["advice_model"], app.OPENROUTER_MODEL)
        self.assertFalse(app.day_payload("2026-12-20")["review_stale"])

        with app.database() as connection:
            connection.execute(
                "UPDATE food_entries SET description = ? WHERE id = ?",
                ("Eggs, toast, and a large orange juice", entry_id),
            )
        self.assertTrue(app.day_payload("2026-12-20")["review_stale"])

    def test_description_is_normalized_without_changing_meaning(self) -> None:
        self.assertEqual(
            app.require_description("  Eggs\t\tand  toast \r\n\r\n\r\n\r\nCoffee  "),
            "Eggs and toast\n\nCoffee",
        )
        self.assertEqual(app.require_description("cafe\u0301"), "caf\u00e9")
        self.assertEqual(app.require_description("eggs, toast, "), "eggs, toast")
        with self.assertRaises(app.ApiError):
            app.require_description("\u00a0\r\n\t")

    def test_food_items_split_lists_and_strip_labels(self) -> None:
        recap = (
            "Breakfast: 2 eggs, whole-grain toast\n"
            "Lunch - chicken salad; iced tea.\n"
            "- apple and peanut butter\n"
            "3) lunch-meat sandwich\n"
            "Dinner: salmon\n  and rice"
        )
        self.assertEqual(
            app.food_items(recap),
            [
                "2 eggs",
                "whole-grain toast",
                "chicken salad",
                "iced tea",
                "apple and peanut butter",
                "lunch-meat sandwich",
                "salmon",
                "rice",
            ],
        )

    def test_food_key_ignores_case_and_punctuation(self) -> None:
        self.assertEqual(app.food_key("Whole-Grain  TOAST!"), "whole grain toast")

    def test_search_ranks_prefix_frequency_and_recency(self) -> None:
        self.add_entry(date="2026-12-01", description="Oatmeal with berries, black coffee")
        self.add_entry(date="2026-12-02", description="Black coffee, oatmeal with berries")
        self.add_entry(date="2026-12-03", description="Iced coffee; Oat milk latte")
        self.add_entry(date="2026-12-04", description="Breakfast: oatmeal WITH berries")
        with app.database() as connection:
            results = app.search_foods(connection, "oat")
            texts = [item["text"] for item in results]
            # Starts-with matches first, most frequent first.
            self.assertEqual(texts, ["oatmeal WITH berries", "Oat milk latte"])
            self.assertEqual(results[0]["count"], 3)
            self.assertEqual(results[0]["last_used"], "2026-12-04")

            # Word-prefix matches follow; frequency breaks ties.
            self.assertEqual(
                [item["text"] for item in app.search_foods(connection, "coffee")],
                ["Black coffee", "Iced coffee"],
            )
            # Substring matches need at least three characters.
            self.assertEqual(app.search_foods(connection, "ea"), [])
            self.assertEqual(
                [item["text"] for item in app.search_foods(connection, "eal")],
                ["oatmeal WITH berries"],
            )
            # An exact match is not suggested back, and blank queries return nothing.
            self.assertEqual(app.search_foods(connection, "iced coffee"), [])
            self.assertEqual(app.search_foods(connection, "  !! "), [])

    def test_search_respects_limit(self) -> None:
        self.add_entry(description=", ".join(f"tea {n}" for n in range(20)))
        with app.database() as connection:
            self.assertEqual(len(app.search_foods(connection, "tea")), app.MAX_SUGGESTIONS)

    def test_empty_day_cannot_be_reviewed(self) -> None:
        with self.assertRaises(app.ApiError) as caught:
            app.create_review("2026-12-20")
        self.assertEqual(caught.exception.status, 400)


if __name__ == "__main__":
    unittest.main()
