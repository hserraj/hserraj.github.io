import unittest
from unittest.mock import call, patch

from scripts import ingest


class ReconcileIndexTests(unittest.TestCase):
    def test_waits_for_listing_before_and_after_deletion(self):
        snapshots = [
            {"obsolete", "old"},
            {"obsolete", "old", "new"},
            {"obsolete", "old", "new"},
            {"old", "new"},
        ]
        with (
            patch.object(ingest, "list_vector_ids", side_effect=snapshots) as listing,
            patch.object(ingest, "vectorize_api") as api,
            patch.object(ingest.time, "sleep") as sleep,
        ):
            def vectorize_api(account_id, token, endpoint, **kwargs):
                self.assertEqual(listing.call_count, 2)
                return {"mutationId": "accepted"} if endpoint == "delete_by_ids" else []

            api.side_effect = vectorize_api
            ingest.reconcile_index("account", "token", {"old", "new"})

        self.assertEqual(listing.call_count, 4)
        self.assertEqual(sleep.call_count, 2)
        api.assert_has_calls([
            call(
                "account", "token", "delete_by_ids", method="POST",
                payload={"ids": ["obsolete"]},
            ),
            call(
                "account", "token", "get_by_ids", method="POST",
                payload={"ids": ["obsolete"]},
            ),
        ])

    def test_never_deletes_when_current_ids_remain_missing(self):
        with (
            patch.object(ingest, "list_vector_ids", return_value={"obsolete", "old"}),
            patch.object(ingest.time, "monotonic", side_effect=[0, ingest.VISIBILITY_TIMEOUT]),
            patch.object(ingest, "vectorize_api") as api,
        ):
            with self.assertRaisesRegex(RuntimeError, "before stale-vector deletion"):
                ingest.reconcile_index("account", "token", {"old", "new"})

        api.assert_not_called()
