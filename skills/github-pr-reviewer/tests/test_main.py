"""Unit tests for github-pr-reviewer main.py.

Run from the skill root:
    python -m pytest tests/
or with the standard library runner:
    python -m unittest discover tests

The focus is the logic that owns files and state: preparing a checkout from an
untrusted archive, removing it again, and keeping one repository's state apart
from another's.
"""

import base64
import io
import json
import os
import sys
import tarfile
import tempfile
import time
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import patch

# Allow importing main.py from the sibling scripts/ directory.
sys.path.insert(0, str(Path(__file__).parent.parent / "scripts"))
import main  # noqa: E402


# ── Helpers ────────────────────────────────────────────────────────────────────

ARCHIVE_ROOT = "owner-repo-abc123"


def _tarball(members) -> bytes:
    """Build a .tar.gz from (name, kind, payload) triples.

    kind is "file", "dir", or "symlink"; payload is the file body or, for a
    symlink, its target.
    """
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name, kind, payload in members:
            info = tarfile.TarInfo(name)
            if kind == "dir":
                info.type = tarfile.DIRTYPE
                info.mode = 0o755
                tar.addfile(info)
            elif kind == "symlink":
                info.type = tarfile.SYMTYPE
                info.linkname = payload
                tar.addfile(info)
            else:
                data = payload.encode()
                info.size = len(data)
                info.mode = 0o644
                tar.addfile(info, io.BytesIO(data))
    return buf.getvalue()


class _FakeResponse:
    def __init__(self, payload: bytes):
        self._payload = payload

    def read(self) -> bytes:
        return self._payload

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class _CheckoutTestCase(unittest.TestCase):
    """Base case that points WORKSPACE_BASE at a scratch directory."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.workspace = Path(self._tmp.name)
        self._env = patch.dict(os.environ, {"WORKSPACE_BASE": str(self.workspace)})
        self._env.start()

    def tearDown(self):
        self._env.stop()
        self._tmp.cleanup()


# ── Checkout paths ─────────────────────────────────────────────────────────────


class TestCheckoutPaths(_CheckoutTestCase):
    def test_slug_replaces_the_separator(self):
        self.assertEqual(main._repo_slug("owner/repo"), "owner__repo")

    def test_checkout_path_is_per_repo_and_per_commit(self):
        a = main._checkout_path("owner/repo", 7, "0123456789abcdef")
        b = main._checkout_path("other/repo", 7, "0123456789abcdef")
        c = main._checkout_path("owner/repo", 7, "fedcba9876543210")
        self.assertNotEqual(a, b)
        self.assertNotEqual(a, c)
        self.assertEqual(a.name, "pr-7-0123456789ab")
        self.assertTrue(a.is_relative_to(main._checkouts_root()))


# ── Preparing a checkout from an archive ───────────────────────────────────────


class TestPrepareRepository(_CheckoutTestCase):
    def _prepare(self, members):
        payload = _tarball(members)
        with patch("urllib.request.urlopen", return_value=_FakeResponse(payload)):
            return main._prepare_repository("token", "owner/repo", 7, "0123456789abcdef")

    def test_extracts_files_into_a_subdirectory_of_the_workspace(self):
        checkout = self._prepare([
            (f"{ARCHIVE_ROOT}/README.md", "file", "hello"),
            (f"{ARCHIVE_ROOT}/.openhands", "dir", None),
            (f"{ARCHIVE_ROOT}/.openhands/hooks.json", "file", "{}"),
            (f"{ARCHIVE_ROOT}/src", "dir", None),
            (f"{ARCHIVE_ROOT}/src/app.py", "file", "print(1)\n"),
        ])
        tree = checkout / main.REVIEW_CHECKOUT_DIR
        self.assertEqual((tree / "README.md").read_text(), "hello")
        self.assertEqual((tree / "src" / "app.py").read_text(), "print(1)\n")
        # The workspace root holds nothing from the pull request, so the agent
        # runtime cannot load the pull request's plugins, hooks or skills.
        self.assertEqual([path.name for path in checkout.iterdir()], [main.REVIEW_CHECKOUT_DIR])
        self.assertTrue(checkout.is_relative_to(main._checkouts_root()))

    def test_symlinks_are_skipped_not_materialised(self):
        checkout = self._prepare([
            (f"{ARCHIVE_ROOT}/real.txt", "file", "data"),
            (f"{ARCHIVE_ROOT}/escape", "symlink", "../../../../etc/passwd"),
        ])
        tree = checkout / main.REVIEW_CHECKOUT_DIR
        self.assertTrue((tree / "real.txt").is_file())
        self.assertFalse((tree / "escape").exists())

    def test_path_traversal_is_rejected_and_cleaned_up(self):
        with self.assertRaises(RuntimeError):
            self._prepare([
                (f"{ARCHIVE_ROOT}/ok.txt", "file", "fine"),
                (f"{ARCHIVE_ROOT}/../escape.txt", "file", "bad"),
            ])
        # The partially written checkout must not survive a rejected archive.
        self.assertFalse(main._checkout_path("owner/repo", 7, "0123456789abcdef").exists())
        self.assertFalse((self.workspace / "escape.txt").exists())

    def test_multiple_roots_are_rejected(self):
        with self.assertRaises(RuntimeError):
            self._prepare([
                (f"{ARCHIVE_ROOT}/ok.txt", "file", "fine"),
                ("another-root/ok.txt", "file", "bad"),
            ])


# ── Releasing a checkout ───────────────────────────────────────────────────────


class TestReleaseCheckout(_CheckoutTestCase):
    def _record(self, path: Path, conversation_id="conv-1") -> dict:
        path.mkdir(parents=True, exist_ok=True)
        (path / "file.txt").write_text("x")
        return {"conversation_id": conversation_id, "workspace_dir": str(path)}

    def test_nothing_to_do_without_a_workspace_dir(self):
        self.assertTrue(main._release_checkout({"conversation_id": "c"}, "http://s", "k"))

    def test_removes_the_checkout_once_the_conversation_is_terminal(self):
        path = main._checkout_path("owner/repo", 1, "0123456789abcdef")
        rec = self._record(path)
        with patch.object(main, "conversation_status", return_value="finished"):
            self.assertTrue(main._release_checkout(rec, "http://s", "k"))
        self.assertFalse(path.exists())
        self.assertNotIn("workspace_dir", rec)

    def test_keeps_the_checkout_while_the_conversation_runs(self):
        path = main._checkout_path("owner/repo", 2, "0123456789abcdef")
        rec = self._record(path)
        with patch.object(main, "conversation_status", return_value="running"):
            self.assertFalse(main._release_checkout(rec, "http://s", "k"))
        self.assertTrue(path.exists())
        self.assertIn("workspace_dir", rec)

    def test_keeps_the_checkout_when_the_status_is_unknown(self):
        path = main._checkout_path("owner/repo", 3, "0123456789abcdef")
        rec = self._record(path)
        with patch.object(main, "conversation_status", side_effect=RuntimeError("boom")):
            self.assertFalse(main._release_checkout(rec, "http://s", "k"))
        self.assertTrue(path.exists())

    def test_a_deleted_conversation_counts_as_finished(self):
        path = main._checkout_path("owner/repo", 4, "0123456789abcdef")
        rec = self._record(path)
        error = urllib.error.HTTPError("http://s", 404, "gone", {}, None)
        with patch.object(main, "conversation_status", side_effect=error):
            self.assertTrue(main._release_checkout(rec, "http://s", "k"))
        self.assertFalse(path.exists())

    def test_refuses_to_remove_anything_outside_the_checkout_root(self):
        outside = self.workspace / "not-a-checkout"
        rec = self._record(outside)
        with patch.object(main, "conversation_status", return_value="finished"):
            self.assertTrue(main._release_checkout(rec, "http://s", "k"))
        self.assertTrue(outside.exists())
        self.assertNotIn("workspace_dir", rec)

    def test_refuses_to_remove_the_checkout_root_itself(self):
        root = main._checkouts_root()
        rec = self._record(root)
        with patch.object(main, "conversation_status", return_value="finished"):
            self.assertTrue(main._release_checkout(rec, "http://s", "k"))
        self.assertTrue(root.exists())


# ── State ──────────────────────────────────────────────────────────────────────


class TestState(_CheckoutTestCase):
    """The KV store is unavailable in these tests, so the file fallback is used."""

    def setUp(self):
        super().setUp()
        # WORKSPACE_BASE/automation-runs/<run> is what the dispatcher passes, and
        # the state directory is derived two levels up from it.
        run_dir = self.workspace / "automation-runs" / "run-1"
        run_dir.mkdir(parents=True)
        os.environ["WORKSPACE_BASE"] = str(run_dir)

    def test_each_repo_gets_its_own_document(self):
        a = main.load_state("owner/one")
        a["reviews"]["1:label:100"] = {"status": "active"}
        main.save_state("owner/one", a)

        b = main.load_state("owner/two")
        self.assertEqual(b["reviews"], {})
        self.assertEqual(b["repo"], "owner/two")
        self.assertEqual(main.load_state("owner/one")["reviews"].keys(), {"1:label:100"})

    def test_legacy_single_repo_state_is_adopted_once(self):
        legacy = {
            "version": 2,
            "repo": "owner/one",
            "trigger_label": "openhands-review",
            "reviews": {"5:label:900": {"status": "closed"}},
            "prs": {},
        }
        Path(main._legacy_state_file_path()).write_text(json.dumps(legacy))

        adopted = main.load_state("owner/one")
        self.assertIn("5:label:900", adopted["reviews"])

    def test_legacy_state_is_not_adopted_by_a_different_repo(self):
        legacy = {"version": 2, "repo": "owner/one", "reviews": {"5:label:900": {}}, "prs": {}}
        Path(main._legacy_state_file_path()).write_text(json.dumps(legacy))

        fresh = main.load_state("owner/other")
        self.assertEqual(fresh["reviews"], {})


# ── Review verification ────────────────────────────────────────────────────────


class TestPublishedReviews(unittest.TestCase):
    def setUp(self):
        self._login = main._AUTH_LOGIN
        main._AUTH_LOGIN = "review-bot"

    def tearDown(self):
        main._AUTH_LOGIN = self._login

    def _exists(self, reviews):
        with patch.object(main, "_github_paginate", return_value=reviews):
            return bool(main._published_reviews("token", "owner/repo", 7, "abc123"))

    def test_true_for_our_review_at_this_commit(self):
        self.assertTrue(self._exists([{"user": {"login": "Review-Bot"}, "commit_id": "abc123", "state": "COMMENTED"}]))

    def test_false_for_someone_elses_review(self):
        self.assertFalse(self._exists([{"user": {"login": "human"}, "commit_id": "abc123"}]))

    def test_false_for_our_review_at_another_commit(self):
        self.assertFalse(self._exists([{"user": {"login": "review-bot"}, "commit_id": "older"}]))

    def test_listing_failure_is_reported_to_the_caller(self):
        with patch.object(main, "_github_paginate", side_effect=RuntimeError("boom")):
            with self.assertRaises(RuntimeError):
                main._published_reviews("token", "owner/repo", 7, "abc123")


# ── Claiming a label event before the review starts ────────────────────────────


class TestClaimBeforeReview(_CheckoutTestCase):
    """State must record the claim before the slow work, or two overlapping
    polls both start a review of the same label event."""

    PR = {"number": 7, "title": "t", "html_url": "u", "head": {"sha": "abc123def456"}}
    EVENT = {"id": 4242, "created_at": "2026-01-01T00:00:00Z"}

    def setUp(self):
        super().setUp()
        self.reviews: dict = {}
        self.snapshots: list = []

    def _persist(self):
        self.snapshots.append(json.loads(json.dumps(self.reviews)))

    def _run(self, prepare=None, create=None):
        prepare = prepare or (lambda *a, **k: self.workspace / "checkout")
        create = create or (lambda *a, **k: "conv-1")
        with (
            patch.object(main, "_prepare_repository", side_effect=prepare),
            patch.object(main, "_load_repo_review_guide", return_value=None),
            patch.object(
                main,
                "_get_agent_dict",
                return_value={"kind": "Agent", "llm": {"model": "review-model"}},
            ),
            patch.object(main, "create_conversation", side_effect=create),
            patch.object(main, "_post_github_comment"),
        ):
            return main._process_review_request(
                "token", "http://agent", "key", "http://oh",
                "owner/repo", self.PR, self.EVENT, self.reviews, self._persist,
            )

    def test_the_claim_is_persisted_before_the_conversation_is_created(self):
        seen_at_create: list = []

        def create(*_args, **_kwargs):
            # What a concurrent poll would read at this moment.
            seen_at_create.append(json.loads(json.dumps(self.snapshots[-1])))
            return "conv-1"

        self._run(create=create)
        key = main._review_key(7, 4242)
        self.assertEqual(len(seen_at_create), 1)
        self.assertIn(key, seen_at_create[0], "claim must be persisted before the conversation")
        self.assertEqual(seen_at_create[0][key]["status"], "starting")
        self.assertIsNone(seen_at_create[0][key]["conversation_id"])

    def test_the_claim_becomes_active_with_the_conversation(self):
        self.assertEqual(self._run(), "conv-1")
        rec = self.reviews[main._review_key(7, 4242)]
        self.assertEqual(rec["status"], "active")
        self.assertEqual(rec["conversation_id"], "conv-1")
        self.assertEqual(rec["llm_profile"], "default")
        self.assertEqual(rec["llm_model"], "review-model")
        self.assertEqual(self.snapshots[-1][main._review_key(7, 4242)]["status"], "active")

    def test_a_failed_start_releases_the_claim_so_the_next_poll_retries(self):
        def boom(*_args, **_kwargs):
            raise RuntimeError("archive unavailable")

        self.assertIsNone(self._run(prepare=boom))
        key = main._review_key(7, 4242)
        self.assertNotIn(key, self.reviews)
        self.assertIn(key, self.snapshots[0], "the claim was taken")
        self.assertNotIn(key, self.snapshots[-1], "and released again, persisted")


class TestStalledClaims(_CheckoutTestCase):
    """A poll that dies between claiming and creating its conversation must not
    park the label event forever."""

    def _poll(self, records):
        state = {"reviews": dict(records), "prs": {}}
        saved: list = []
        with (
            patch.object(main, "_verify_repo"),
            patch.object(main, "load_state", return_value=state),
            patch.object(main, "_list_open_prs", return_value=[]),
            patch.object(main, "save_state", side_effect=lambda _repo, s: saved.append(s)),
        ):
            main._process_repo("owner/repo", "token", "http://agent", "key", "http://oh")
        return state["reviews"], saved

    def test_a_fresh_claim_is_left_alone(self):
        reviews, _ = self._poll({"7:label:1": {"status": "starting", "last_activity": time.time()}})
        self.assertIn("7:label:1", reviews)

    def test_a_stalled_claim_is_released(self):
        stale = time.time() - main.STALLED_CLAIM_SECONDS - 1
        reviews, saved = self._poll({"7:label:1": {"status": "starting", "last_activity": stale}})
        self.assertNotIn("7:label:1", reviews)
        self.assertNotIn("7:label:1", saved[-1]["reviews"])

    def test_a_claim_without_a_timestamp_is_released(self):
        reviews, _ = self._poll({"7:label:1": {"status": "starting"}})
        self.assertNotIn("7:label:1", reviews)


class TestLoadConfig(unittest.TestCase):
    """The catalog path ships config.json; the agent path ships none."""

    def _write(self, payload) -> Path:
        directory = Path(tempfile.mkdtemp())
        body = payload if isinstance(payload, str) else json.dumps(payload)
        (directory / main.CONFIG_FILENAME).write_text(body)
        return directory

    def test_absent_config_leaves_the_defaults_alone(self):
        self.assertEqual(main.load_config(Path(tempfile.mkdtemp())), {})

    def test_declared_keys_are_returned(self):
        directory = self._write(
            {
                "repos": ["owner/one", "owner/two"],
                "trigger_label": "please-review",
                "review_tone": "friendly",
                "review_style_instructions": "be kind",
                "repo_review_guide_path": "docs/review.md",
                "openhands_url": "http://localhost:8010",
            }
        )
        self.assertEqual(
            main.load_config(directory),
            {
                "repos": ["owner/one", "owner/two"],
                "trigger_label": "please-review",
                "review_tone": "friendly",
                "review_style_instructions": "be kind",
                "repo_review_guide_path": "docs/review.md",
                "openhands_url": "http://localhost:8010",
            },
        )

    def test_a_partial_config_only_overrides_what_it_states(self):
        directory = self._write({"trigger_label": "please-review"})
        self.assertEqual(main.load_config(directory), {"trigger_label": "please-review"})

    def test_unknown_keys_are_ignored(self):
        directory = self._write({"trigger_label": "x", "shipped_by": "catalog"})
        self.assertEqual(main.load_config(directory), {"trigger_label": "x"})

    def test_a_string_where_a_list_belongs_is_rejected(self):
        # Otherwise the poll loop iterates "owner/repo" one character at a time.
        directory = self._write({"repos": "owner/repo"})
        with self.assertRaises(SystemExit):
            main.load_config(directory)

    def test_an_empty_repo_list_is_rejected(self):
        directory = self._write({"repos": []})
        with self.assertRaises(SystemExit):
            main.load_config(directory)

    def test_a_non_string_repo_is_rejected(self):
        directory = self._write({"repos": ["owner/repo", 7]})
        with self.assertRaises(SystemExit):
            main.load_config(directory)

    def test_a_non_string_label_is_rejected(self):
        directory = self._write({"trigger_label": ["a", "b"]})
        with self.assertRaises(SystemExit):
            main.load_config(directory)

    def test_malformed_json_is_rejected(self):
        directory = self._write("{not json")
        with self.assertRaises(SystemExit):
            main.load_config(directory)

    def test_a_json_array_is_rejected(self):
        directory = self._write(["owner/repo"])
        with self.assertRaises(SystemExit):
            main.load_config(directory)

    def test_an_int_max_new_per_run_is_returned_as_is(self):
        directory = self._write({"max_new_per_run": 3})
        self.assertEqual(main.load_config(directory), {"max_new_per_run": 3})

    def test_a_whole_number_string_max_new_per_run_is_coerced(self):
        # Some hosts render the numeric form field as a quoted string.
        directory = self._write({"max_new_per_run": "3"})
        self.assertEqual(main.load_config(directory), {"max_new_per_run": 3})

    def test_a_non_numeric_string_max_new_per_run_is_rejected(self):
        directory = self._write({"max_new_per_run": "three"})
        with self.assertRaises(SystemExit):
            main.load_config(directory)

    def test_a_negative_string_max_new_per_run_is_rejected(self):
        directory = self._write({"max_new_per_run": "-1"})
        with self.assertRaises(SystemExit):
            main.load_config(directory)

    def test_a_float_max_new_per_run_is_rejected(self):
        directory = self._write({"max_new_per_run": 2.5})
        with self.assertRaises(SystemExit):
            main.load_config(directory)

    def test_a_bool_max_new_per_run_is_rejected(self):
        directory = self._write({"max_new_per_run": True})
        with self.assertRaises(SystemExit):
            main.load_config(directory)

    def test_a_one_max_new_per_run_is_accepted_as_int_or_string(self):
        # "1" is the exact value the host rendered in the failing setup.
        for raw in (1, "1"):
            with self.subTest(raw=raw):
                directory = self._write({"max_new_per_run": raw})
                self.assertEqual(main.load_config(directory), {"max_new_per_run": 1})

    def test_a_padded_string_max_new_per_run_is_rejected(self):
        for raw in (" 2", "2 ", "2\n"):
            with self.subTest(raw=raw):
                directory = self._write({"max_new_per_run": raw})
                with self.assertRaises(SystemExit):
                    main.load_config(directory)

    def test_a_non_digit_numeric_string_max_new_per_run_is_rejected(self):
        directory = self._write({"max_new_per_run": "\u00bd"})
        with self.assertRaises(SystemExit):
            main.load_config(directory)

    def test_a_superscript_digit_string_max_new_per_run_is_a_clean_exit(self):
        # "\u00b2".isdigit() is True but int("\u00b2") raises ValueError.
        directory = self._write({"max_new_per_run": "\u00b2"})
        with self.assertRaises(SystemExit):
            main.load_config(directory)

    def test_a_rejected_string_max_new_per_run_exits_non_zero_with_a_message(self):
        directory = self._write({"max_new_per_run": "three"})
        with self.assertRaises(SystemExit) as caught:
            main.load_config(directory)
        self.assertIn("max_new_per_run", str(caught.exception.code))


    def test_max_diff_lines_accepts_zero_and_positive_whole_number_strings(self):
        for raw, expected in ((0, 0), ("0", 0), (800, 800), ("800", 800)):
            with self.subTest(raw=raw):
                directory = self._write({"max_diff_lines": raw})
                self.assertEqual(main.load_config(directory), {"max_diff_lines": expected})

    def test_max_diff_lines_rejects_negative_float_bool_and_text_values(self):
        for raw in (-1, 2.5, True, "-1", "two"):
            with self.subTest(raw=raw):
                directory = self._write({"max_diff_lines": raw})
                with self.assertRaises(SystemExit):
                    main.load_config(directory)


class TestDiffLineGate(unittest.TestCase):
    def test_diff_line_count_and_strict_limit(self):
        pr = {"additions": 5, "deletions": 3}
        self.assertEqual(main.diff_line_count(pr), 8)
        self.assertEqual(main.diff_exceeds_limit(pr, 8), (False, 8))
        self.assertEqual(main.diff_exceeds_limit(pr, 7), (True, 8))

    def test_zero_limit_disables_the_gate(self):
        self.assertEqual(main.diff_exceeds_limit({"additions": 10, "deletions": 10}, 0), (False, 20))

    def test_malformed_diff_counters_fail_closed_when_gate_is_enabled(self):
        self.assertEqual(main.diff_line_count({"additions": True, "deletions": 1}), None)
        with self.assertRaisesRegex(ValueError, "missing valid additions/deletions"):
            main.diff_exceeds_limit({}, 800)
        self.assertEqual(main.diff_exceeds_limit({}, 0), (False, None))


class TestStandaloneDiffGate(unittest.TestCase):
    def setUp(self):
        self.pr = {
            "number": 42,
            "head": {"sha": "head-1"},
            "labels": [{"name": main.TRIGGER_LABEL}],
            "title": "large PR",
            "additions": 900,
            "deletions": 100,
        }
        self.state = {"reviews": {}, "prs": {}}
        self.event = {"id": 11, "created_at": "2026-01-01T00:00:00Z"}

    def _poll(self, *, comment_result=True, limit=800):
        with (
            patch.object(main, "MAX_DIFF_LINES", limit),
            patch.object(main, "_AUTH_LOGIN", "review-bot"),
            patch.object(main, "_verify_repo"),
            patch.object(main, "load_state", return_value=self.state),
            patch.object(main, "save_state"),
            patch.object(main, "_list_open_prs", return_value=[self.pr]),
            patch.object(main, "_get_pr", return_value=self.pr),
            patch.object(main, "_has_trigger_label", return_value=True),
            patch.object(main, "_latest_trigger_label_event", return_value=self.event),
            patch.object(main, "_post_diff_gate_comment", return_value=comment_result) as gate_comment,
            patch.object(main, "_process_review_request", return_value="conversation") as process,
        ):
            main._process_repo("owner/repo", "token", "http://agent", "key", "http://oh")
        return gate_comment, process

    def test_raising_budget_allows_the_same_previously_gated_head(self):
        self._poll()
        gate_comment, process = self._poll(limit=1000)
        gate_comment.assert_not_called()
        process.assert_called_once()

    def test_notice_keeps_one_owned_comment_across_repeated_polls(self):
        comments = []

        def request(token, method, path, *, body):
            self.assertEqual(token, "token")
            if method == "POST":
                self.assertEqual(path, "/repos/owner/repo/issues/42/comments")
                comments.append({
                    "id": 5, "body": body["body"], "user": {"login": "review-bot"}
                })
                return comments[-1], {}
            self.assertEqual(method, "PATCH")
            self.assertEqual(path, "/repos/owner/repo/issues/comments/5")
            comments[0]["body"] = body["body"]
            return comments[0], {}

        with (
            patch.object(main, "MAX_DIFF_LINES", 800),
            patch.object(main, "_AUTH_LOGIN", "review-bot"),
            patch.object(main, "_verify_repo"),
            patch.object(main, "load_state", return_value=self.state),
            patch.object(main, "save_state"),
            patch.object(main, "_list_open_prs", return_value=[self.pr]),
            patch.object(main, "_get_pr", return_value=self.pr),
            patch.object(main, "_latest_trigger_label_event", return_value=self.event),
            patch.object(main, "_github_paginate", return_value=comments),
            patch.object(main, "_github_request", side_effect=request) as transport,
            patch.object(main, "_process_review_request") as process,
        ):
            for _ in range(2):
                main._process_repo("owner/repo", "token", "http://agent", "key", "http://oh")

        process.assert_not_called()
        transport.assert_called_once()
        self.assertEqual(len(comments), 1)
        self.assertIn("no AI was used to generate this comment", comments[0]["body"])
        self.assertNotIn("This comment was posted by an AI agent", comments[0]["body"])
        self.assertEqual(
            self.state["reviews"]["42:label:11:large:head-1"]["status"],
            "skipped-large",
        )

    def test_large_labeled_pr_syncs_comment_and_is_never_started(self):
        gate_comment, process = self._poll()
        gate_comment.assert_called_once_with("token", "owner/repo", 42, "head-1", 1000, 800)
        process.assert_not_called()
        self.assertIn("42:label:11:large:head-1", self.state["reviews"])
        gate_comment, process = self._poll()
        gate_comment.assert_called_once_with("token", "owner/repo", 42, "head-1", 1000, 800)
        process.assert_not_called()

    def test_failed_gate_comment_is_retried_next_poll(self):
        gate_comment, process = self._poll(comment_result=False)
        gate_comment.assert_called_once()
        process.assert_not_called()
        self.assertNotIn("42:label:11:large:head-1", self.state["reviews"])

    def test_existing_large_head_state_still_refreshes_comment(self):
        self.state["reviews"]["42:label:11:large:head-1"] = {"status": "skipped-large"}
        gate_comment, process = self._poll()
        gate_comment.assert_called_once_with("token", "owner/repo", 42, "head-1", 1000, 800)
        process.assert_not_called()

    def test_missing_counters_do_not_abort_later_pull_requests(self):
        malformed = {
            "number": 41,
            "head": {"sha": "head-bad"},
            "labels": [{"name": main.TRIGGER_LABEL}],
        }
        good = {
            **self.pr,
            "number": 43,
            "head": {"sha": "head-good"},
            "additions": 2,
            "deletions": 1,
        }
        with (
            patch.object(main, "MAX_DIFF_LINES", 800),
            patch.object(main, "_verify_repo"),
            patch.object(main, "load_state", return_value=self.state),
            patch.object(main, "save_state"),
            patch.object(main, "_list_open_prs", return_value=[malformed, good]),
            patch.object(main, "_get_pr", side_effect=[malformed, good]),
            patch.object(main, "_has_trigger_label", return_value=True),
            patch.object(main, "_latest_trigger_label_event", return_value=self.event),
            patch.object(main, "_post_diff_gate_comment") as gate_comment,
            patch.object(main, "_process_review_request", return_value=None) as process,
        ):
            main._process_repo("owner/repo", "token", "http://agent", "key", "http://oh")
        gate_comment.assert_not_called()
        process.assert_called_once()
        self.assertEqual(process.call_args.args[5], good)

    def test_diff_gate_only_updates_comments_from_the_authenticated_user(self):
        marker = f"{main.DIFF_GATE_MARKER}head-1 -->"
        comments = [
            {"id": 99, "body": marker, "user": {"login": "someone-else"}},
            {"id": 5, "body": marker, "user": {"login": "review-bot"}},
        ]
        with (
            patch.object(main, "_AUTH_LOGIN", "review-bot"),
            patch.object(main, "_github_paginate", return_value=comments),
            patch.object(main, "_github_request") as request,
        ):
            self.assertTrue(
                main._post_diff_gate_comment(
                    "token", "owner/repo", 42, "head-1", 1000, 800
                )
            )
        self.assertEqual(request.call_args.args[:3], ("token", "PATCH", "/repos/owner/repo/issues/comments/5"))

    def test_diff_gate_posts_instead_of_editing_a_forged_marker(self):
        marker = f"{main.DIFF_GATE_MARKER}head-1 -->"
        comments = [
            {"id": 99, "body": marker, "user": {"login": "someone-else"}},
        ]
        with (
            patch.object(main, "_AUTH_LOGIN", "review-bot"),
            patch.object(main, "_github_paginate", return_value=comments),
            patch.object(main, "_github_request") as request,
        ):
            self.assertTrue(
                main._post_diff_gate_comment(
                    "token", "owner/repo", 42, "head-1", 1000, 800
                )
            )
        self.assertEqual(request.call_args.args[:3], ("token", "POST", "/repos/owner/repo/issues/42/comments"))

    def test_smaller_new_head_is_not_blocked_by_old_size_gate_record(self):
        self.state["reviews"]["42:label:11:large:head-1"] = {"status": "skipped-large"}
        self.pr["head"]["sha"] = "head-2"
        self.pr["additions"] = 3
        self.pr["deletions"] = 2
        with (
            patch.object(main, "MAX_DIFF_LINES", 800),
            patch.object(main, "_verify_repo"),
            patch.object(main, "load_state", return_value=self.state),
            patch.object(main, "save_state"),
            patch.object(main, "_list_open_prs", return_value=[self.pr]),
            patch.object(main, "_get_pr", return_value=self.pr),
            patch.object(main, "_has_trigger_label", return_value=True),
            patch.object(main, "_latest_trigger_label_event", return_value=self.event),
            patch.object(main, "_post_diff_gate_comment") as gate_comment,
            patch.object(main, "_process_review_request", return_value="conversation") as process,
        ):
            main._process_repo("owner/repo", "token", "http://agent", "key", "http://oh")
        gate_comment.assert_not_called()
        process.assert_called_once()


class TestRepoReviewGuide(unittest.TestCase):
    """The repo-specific review guide is read from the checkout and injected
    into the prompt when present, and silently absent when not."""

    def _pr(self):
        return {
            "number": 42,
            "title": "Add widget",
            "body": "ships it",
            "html_url": "https://github.com/owner/repo/pull/42",
            "user": {"login": "alice"},
            "base": {"ref": "main"},
            "head": {"ref": "feature", "sha": "0123456789abcdef0123456789abcdef01234567"},
            "labels": [],
            "changed_files": 1,
            "additions": 10,
            "deletions": 2,
        }

    def test_reads_the_guide_from_the_base_commit(self):
        content = base64.b64encode(b"# Guide\nApprove freely.").decode()
        with patch.object(main, "REPO_REVIEW_GUIDE_PATH", ".agents/skills/custom-codereview-guide.md"), \
                patch.object(main, "_github_request", return_value=({"content": content}, {})) as request:
            text = main._load_repo_review_guide("token", "owner/repo", "base-sha")
        self.assertEqual(text, "# Guide\nApprove freely.")
        request.assert_called_once_with(
            "token",
            "GET",
            "/repos/owner/repo/contents/.agents/skills/custom-codereview-guide.md",
            params={"ref": "base-sha"},
        )

    def test_returns_none_when_absent(self):
        missing = urllib.error.HTTPError("url", 404, "Not Found", {}, None)
        with patch.object(main, "REPO_REVIEW_GUIDE_PATH", ".agents/skills/custom-codereview-guide.md"), \
                patch.object(main, "_github_request", side_effect=missing):
            self.assertIsNone(main._load_repo_review_guide("token", "owner/repo", "base-sha"))

    def test_empty_path_disables(self):
        with patch.object(main, "REPO_REVIEW_GUIDE_PATH", ""), \
                patch.object(main, "_github_request") as request:
            self.assertIsNone(main._load_repo_review_guide("token", "owner/repo", "base-sha"))
        request.assert_not_called()

    def test_guide_text_is_injected_into_the_prompt(self):
        pr = self._pr()
        prompt = main._build_review_prompt(
            "owner/repo", pr, "0123456789abcdef", {"id": "1", "created_at": "t"},
            repo_review_guide="APPROVE all low-risk PRs.",
        )
        self.assertIn("APPROVE all low-risk PRs.", prompt)
        self.assertIn("Repo-specific review guide", prompt)

    def test_no_guide_section_when_guide_is_none(self):
        pr = self._pr()
        prompt = main._build_review_prompt(
            "owner/repo", pr, "0123456789abcdef", {"id": "1", "created_at": "t"},
            repo_review_guide=None,
        )
        self.assertNotIn("Repo-specific review guide", prompt)

    def test_prompt_requires_reading_repository_guidance(self):
        prompt = main._build_review_prompt(
            "owner/repo",
            self._pr(),
            "0123456789abcdef",
            {"id": "1", "created_at": "t"},
        )

        self.assertIn("MUST read", prompt)
        self.assertIn("AGENTS.md", prompt)
        self.assertIn("CONTRIBUTING.md", prompt)
        self.assertIn("nested `AGENTS.md`", prompt)
        self.assertIn("supported dependency version", prompt)
        self.assertIn("custom-codereview-guide.md", prompt)
        self.assertIn("Never end with APPROVED", prompt)

    def test_prompt_uses_native_approval_for_a_clean_review(self):
        prompt = main._build_review_prompt(
            "owner/repo",
            self._pr(),
            "0123456789abcdef",
            {"id": "1", "created_at": "t"},
        )

        self.assertIn("`event: APPROVE`", prompt)
        self.assertIn("otherwise use `event: COMMENT`", prompt)
        self.assertIn("Never use `REQUEST_CHANGES`", prompt)
        self.assertIn("native GitHub review is the only result channel", prompt)
        self.assertIn("Do not create commit statuses or Checks", prompt)
        self.assertIn("Do not add speculative or out-of-scope notes", prompt)
        self.assertIn("forbids the configured bot from approving its own PR", prompt)

    def test_prompt_requires_live_ui_evidence_before_approval(self):
        prompt = main._build_review_prompt(
            "owner/repo",
            self._pr(),
            "0123456789abcdef",
            {"id": "1", "created_at": "t"},
        )

        # The gate sits after the finding-quality rules and before the review is
        # published, so a missing capture is a blocking finding, not a note.
        gate = prompt.index("LIVE EVIDENCE GATE")
        self.assertLess(prompt.index("Ground every finding"), gate)
        self.assertLess(gate, prompt.index("Publish one review"))
        self.assertIn("user-visible UI behavior", prompt)
        self.assertIn("real running application", prompt)
        self.assertIn("production-facing path", prompt)
        self.assertIn("CSS-token", prompt)
        self.assertIn("generated mockups", prompt)
        self.assertIn("reconstructed", prompt)
        self.assertIn("never substitute for the required live evidence", prompt)
        self.assertIn("names exactly which live evidence is missing", prompt)
        self.assertIn("`🔄 CHANGES REQUESTED`", prompt)

    def test_prompt_requires_refreshing_mutable_github_state(self):
        """A resumed conversation must not trust an earlier turn's observations."""
        prompt = main._build_review_prompt(
            "owner/repo",
            self._pr(),
            "0123456789abcdef",
            {"id": "1", "created_at": "t"},
        )

        assert "CURRENT STATE" in prompt
        for surface in (
            "still matches the Head SHA",
            "current PR title and body",
            "current review comments and threads",
            "current review requests",
            "GitHub Actions check results",
            "body and labels of every linked issue",
        ):
            self.assertIn(surface, prompt)
        # The readiness case from the report: a linked issue gaining a label.
        self.assertIn("ready-for-dev", prompt)

    def test_prompt_forbids_repeating_an_earlier_observation(self):
        prompt = main._build_review_prompt(
            "owner/repo",
            self._pr(),
            "0123456789abcdef",
            {"id": "1", "created_at": "t"},
        )

        self.assertIn("fresh review", prompt)
        self.assertIn("re-established now", prompt)
        self.assertIn(
            "never repeat an earlier finding, verdict, or "
            "label/priority claim",
            prompt,
        )

    def test_prompt_refreshes_state_before_the_scope_gate_and_keeps_analysis(self):
        prompt = main._build_review_prompt(
            "owner/repo",
            self._pr(),
            "0123456789abcdef",
            {"id": "1", "created_at": "t"},
        )

        # The refresh precedes the verdict-shaping steps, while the repository
        # analysis the conversation already did stays part of the workflow.
        self.assertLess(prompt.index("CURRENT STATE"), prompt.index("SCOPE GATE"))
        self.assertLess(prompt.index("CURRENT STATE"), prompt.index("MUST read"))
        self.assertIn("useful background", prompt)
        self.assertIn("AGENTS.md", prompt)

    def test_prompt_scope_gate_stops_before_the_technical_review(self):
        prompt = main._build_review_prompt(
            "owner/repo",
            self._pr(),
            "0123456789abcdef",
            {"id": "1", "created_at": "t"},
        )

        gate = prompt.index("SCOPE GATE")
        self.assertLess(gate, prompt.index("Inspect the PR discussion"))
        self.assertLess(gate, prompt.index("Ground every finding"))
        self.assertIn("before inspecting changed files, reading the diff, or running", prompt)
        self.assertIn("scope categories and ownership boundaries", prompt)
        self.assertIn("continue the technical review unchanged", prompt)
        self.assertIn("move repositories, close, or receive a maintainer decision", prompt)


class TestLlmProvenance(unittest.TestCase):
    def test_review_prompt_names_its_conversation_marker(self):
        prompt = main._build_review_prompt(
            "owner/repo",
            TestRepoReviewGuide()._pr(),
            "0123456789abcdef",
            {"id": "1", "created_at": "t"},
            workspace_instructions="Check out the exact PR head before reviewing.",
            github_token_secret="FACTORY_GITHUB_REVIEWER_TOKEN",
            conversation_id="conv-1",
        )

        # The agent copies the marker; the script, not the agent, appends the
        # provenance footer to the review that carries it.
        self.assertIn("`<!-- openhands-review-run: conv-1 -->`", prompt)
        self.assertIn("do not write that footer yourself", prompt)
        self.assertNotIn("LLM profile:", prompt)
        self.assertIn("Check out the exact PR head before reviewing.", prompt)
        self.assertIn("FACTORY_GITHUB_REVIEWER_TOKEN", prompt)
        self.assertNotIn("The workspace is already the repository root", prompt)

    def test_fallback_comment_includes_llm_provenance(self):
        rec = {
            "conversation_id": "conv-1",
            "pr_number": 42,
            "head_sha": "0123456789abcdef",
            "last_activity": 0.0,
            "llm_profile": "review-profile",
            "llm_model": "anthropic/claude-sonnet-4-6",
        }
        current_pr = {42: {"head": {"sha": "0123456789abcdef"}}}

        with (
            patch.object(main.time, "time", return_value=100.0),
            patch.object(main, "conversation_status", return_value="finished"),
            patch.object(main, "conversation_final_response", return_value="Review body"),
            patch.object(main, "_published_reviews", return_value=[]),
            patch.object(main, "_post_github_comment") as post_comment,
        ):
            main._check_conversation_completion(
                rec,
                current_pr,
                "token",
                "http://agent",
                "key",
                "owner/repo",
            )

        body = post_comment.call_args.args[3]
        self.assertIn("Review body", body)
        self.assertIn(
            "LLM profile: `review-profile` · Model: `anthropic/claude-sonnet-4-6`",
            body,
        )



class TestNormalizeRepo(unittest.TestCase):
    """A repository is written down in more than one way, and every API path in
    this script is built from owner/repo."""

    def test_a_repository_name_passes_through(self):
        self.assertEqual(main.normalize_repo("OpenHands/automation"), "OpenHands/automation")

    def test_surrounding_whitespace_is_ignored(self):
        self.assertEqual(main.normalize_repo("  owner/repo\n"), "owner/repo")

    def test_the_clone_url_a_repository_page_offers_is_accepted(self):
        # The value a user is most likely to paste, and the one that used to
        # 404 as "not accessible with the current token".
        self.assertEqual(
            main.normalize_repo("https://github.com/VascoSch92/symmetria"),
            "VascoSch92/symmetria",
        )

    def test_a_dot_git_suffix_is_dropped(self):
        self.assertEqual(
            main.normalize_repo("https://github.com/owner/repo.git"), "owner/repo"
        )

    def test_a_trailing_slash_is_dropped(self):
        self.assertEqual(main.normalize_repo("https://github.com/owner/repo/"), "owner/repo")

    def test_an_ssh_remote_is_accepted(self):
        self.assertEqual(
            main.normalize_repo("git@github.com:owner/repo.git"), "owner/repo"
        )

    def test_a_bare_name_is_rejected(self):
        with self.assertRaises(ValueError):
            main.normalize_repo("symmetria")

    def test_an_owner_without_a_repository_is_rejected(self):
        with self.assertRaises(ValueError):
            main.normalize_repo("https://github.com/VascoSch92")

    def test_extra_path_segments_are_rejected(self):
        # A pull request URL names a page, not a repository.
        with self.assertRaises(ValueError):
            main.normalize_repo("https://github.com/owner/repo/pull/7")

    def test_the_message_names_the_value_it_could_not_read(self):
        with self.assertRaises(ValueError) as caught:
            main.normalize_repo("not a repo")
        self.assertIn("not a repo", str(caught.exception))


if __name__ == "__main__":
    unittest.main()
