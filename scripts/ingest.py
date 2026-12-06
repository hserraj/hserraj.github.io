
import hashlib
import json
import os
import sys
import textwrap
import time

from pathlib import Path
from getpass import getpass
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError
from bs4 import BeautifulSoup


# ==========================================
# CONFIGURATION
# ==========================================

ROOT = Path(__file__).resolve().parents[1]

BASE_URL = "https://hserraj.github.io"

API_URL = (
    "https://portfolio-assistant.hserraj75.workers.dev"
    "/admin/index"
)

INDEX_NAME = "portfolio-knowledge"

CHUNK_SIZE = 1400
CHUNK_OVERLAP = 200
BATCH_SIZE = 10

DELETE_BATCH_SIZE = 100
VISIBILITY_TIMEOUT = 300
POLL_INTERVAL = 5


# ==========================================
# DOCUMENT EXTRACTION
# ==========================================

def extract_document(path):

    soup = BeautifulSoup(
        path.read_text(encoding="utf-8"),
        "html.parser"
    )

    title = (
        soup.title.get_text(strip=True)
        if soup.title else path.stem
    )

    main = soup.find("main") or soup.body or soup

    # Remove irrelevant website components
    for element in main.select(
        "script, style, nav, footer, form, "
        "noscript, .portfolio-chat"
    ):
        element.decompose()

    text = main.get_text(" ", strip=True)
    text = " ".join(text.split())

    relative_path = path.relative_to(ROOT).as_posix()

    return {
        "title": title,
        "text": text,
        "url": f"{BASE_URL}/{relative_path}"
    }


# ==========================================
# DOCUMENT CHUNKING
# ==========================================

def chunk_document(document):

    passages = textwrap.wrap(
        document["text"],
        width=CHUNK_SIZE
    )

    chunks = []

    for i, passage in enumerate(passages):

        # Preserve context across chunk boundaries
        if i > 0:
            previous = passages[i - 1][-CHUNK_OVERLAP:]
            passage = previous + " " + passage

        # Stable identifier for repeated indexing
        raw_id = f'{document["url"]}:{i}'

        chunk_id = hashlib.sha256(
            raw_id.encode("utf-8")
        ).hexdigest()[:40]

        chunks.append({
            "id": chunk_id,
            "title": document["title"],
            "text": passage,
            "url": document["url"]
        })

    return chunks


# ==========================================
# HTTP REQUEST HELPER
# ==========================================

def request_json(request, secret, timeout=60):

    try:

        with urlopen(request, timeout=timeout) as response:
            return json.loads(response.read())

    except HTTPError as e:

        error_body = e.read().decode(
            "utf-8",
            errors="replace"
        )

        # Never display credentials in error output
        if secret:
            error_body = error_body.replace(
                secret,
                "[REDACTED]"
            )

        print("\n" + "=" * 50)
        print("API REQUEST FAILED")
        print("=" * 50)
        print(f"Endpoint: {request.full_url}")
        print(f"HTTP Status: {e.code}")
        print(f"Reason: {e.reason}")
        print(f"Server response: {error_body}")
        print("=" * 50)

        raise SystemExit(1) from None

    except URLError as e:

        print(f"\nConnection error: {e.reason}")

        raise SystemExit(1) from None


# ==========================================
# SUBMIT CHUNKS TO CLOUDFLARE WORKER
# ==========================================

def index_batch(batch, api_key):

    payload = json.dumps({
        "chunks": batch
    }).encode("utf-8")

    request = Request(
        API_URL,
        data=payload,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "User-Agent": "Portfolio-Ingestion/1.0",
            "Accept": "application/json"
        },
        method="POST"
    )

    result = request_json(
        request,
        api_key,
        timeout=120
    )

    if not result.get("success"):
        raise RuntimeError(
            "Worker indexing request failed"
        )

    if result.get("submitted") != len(batch):
        raise RuntimeError(
            "Unexpected number of submitted vectors"
        )

    return result


# ==========================================
# CLOUDFLARE VECTORIZE REST API
# ==========================================

def vectorize_api(
    account_id,
    token,
    endpoint,
    method="GET",
    payload=None
):

    url = (
        "https://api.cloudflare.com/client/v4"
        f"/accounts/{account_id}"
        f"/vectorize/v2/indexes/{INDEX_NAME}"
        f"/{endpoint}"
    )

    request = Request(
        url,
        data=(
            json.dumps(payload).encode("utf-8")
            if payload is not None
            else None
        ),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "User-Agent": "Portfolio-Ingestion/1.0",
            "Accept": "application/json"
        },
        method=method
    )

    data = request_json(
        request,
        token,
        timeout=60
    )

    if not data.get("success"):
        raise RuntimeError(
            "Vectorize API request failed"
        )

    return data["result"]


# ==========================================
# LIST ALL VECTOR IDS
# ==========================================

def list_vector_ids(account_id, token):

    ids = set()
    cursor = None
    seen_cursors = set()

    while True:

        params = {
            "count": 1000
        }

        if cursor:
            params["cursor"] = cursor

        result = vectorize_api(
            account_id,
            token,
            "list?" + urlencode(params)
        )

        ids.update(
            item["id"]
            for item in result["vectors"]
        )

        # All pages have been retrieved
        if not result["isTruncated"]:
            break

        next_cursor = result.get("nextCursor")

        if not next_cursor or next_cursor in seen_cursors:
            raise RuntimeError(
                "Invalid pagination cursor"
            )

        seen_cursors.add(next_cursor)
        cursor = next_cursor

    return ids


# ==========================================
# VERIFY VECTORIZE READ-BACK
# ==========================================

def get_vector_metadata(account_id, token, ids):

    vectors = vectorize_api(
        account_id,
        token,
        "get_by_ids",
        method="POST",
        payload={"ids": ids}
    )
    return {vector["id"]: vector.get("metadata") for vector in vectors}


def wait_for_vectors(account_id, token, ids, expected_metadata):

    # Read the vectors themselves so a later mutation cannot hide a
    # completed write by replacing the index's mutation watermark.
    deadline = time.monotonic() + VISIBILITY_TIMEOUT
    while True:
        actual_metadata = get_vector_metadata(account_id, token, ids)
        if actual_metadata == expected_metadata:
            return
        if time.monotonic() >= deadline:
            break
        time.sleep(POLL_INTERVAL)

    raise RuntimeError(
        f"Vectorize returned {len(actual_metadata)} of {len(ids)} requested vectors "
        f"after {VISIBILITY_TIMEOUT} seconds. "
        f"Expected {len(expected_metadata)} vectors with matching metadata."
    )


# ==========================================
# RECONCILE THE VECTORIZE INDEX
# ==========================================

def wait_for_listing(account_id, token, current_ids, *, allow_obsolete):
    """Wait for list-vectors to reflect the writes verified by ID."""
    deadline = time.monotonic() + VISIBILITY_TIMEOUT
    while True:
        stored_ids = list_vector_ids(account_id, token)
        missing_ids = current_ids - stored_ids
        obsolete_ids = stored_ids - current_ids
        if not missing_ids and (allow_obsolete or not obsolete_ids):
            return stored_ids
        if time.monotonic() >= deadline:
            break
        time.sleep(POLL_INTERVAL)

    phase = "before stale-vector deletion" if allow_obsolete else "after stale-vector deletion"
    raise RuntimeError(
        f"Vectorize listing did not converge {phase} within {VISIBILITY_TIMEOUT} seconds "
        f"({len(missing_ids)} current IDs missing, {len(obsolete_ids)} obsolete IDs listed)."
    )


def reconcile_index(
    account_id,
    token,
    current_ids
):

    # Safety check: never reconcile an empty index
    if not current_ids:
        raise RuntimeError(
            "Refusing to reconcile an empty knowledge base"
        )

    print("\nReconciling Vectorize index...\n")

    # Listing can lag behind direct read-back. Keep the deletion guard
    # until a complete listing includes every current vector.
    stored_ids = wait_for_listing(
        account_id, token, current_ids, allow_obsolete=True
    )

    # Identify vectors no longer present in the portfolio
    stale_ids = sorted(
        stored_ids - current_ids
    )

    print(f"Current vectors: {len(current_ids)}")
    print(f"Stored vectors: {len(stored_ids)}")
    print(f"Obsolete vectors: {len(stale_ids)}")

    if not stale_ids:

        print("No obsolete vectors to delete.")

    else:

        # Delete obsolete vectors in batches
        for i in range(
            0,
            len(stale_ids),
            DELETE_BATCH_SIZE
        ):

            batch = stale_ids[
                i:i + DELETE_BATCH_SIZE
            ]

            vectorize_api(
                account_id,
                token,
                "delete_by_ids",
                method="POST",
                payload={
                    "ids": batch
                }
            )

            # Confirm deletion before continuing
            wait_for_vectors(account_id, token, batch, {})

            print(
                f"Deleted {len(batch)} obsolete vectors"
            )

        # A deletion can be visible by ID before it reaches the listing.
        stored_ids = wait_for_listing(
            account_id, token, current_ids, allow_obsolete=False
        )

    print(f"\nFinal vector count: {len(stored_ids)}")

    print(
        "Knowledge base synchronized successfully!"
    )


# ==========================================
# LOAD CREDENTIALS
# ==========================================

def load_credential(name, secret=True):

    value = os.getenv(name, "").strip()

    if not value:

        # GitHub Actions must not wait for manual input
        if os.getenv("CI") or not sys.stdin.isatty():

            raise RuntimeError(
                f"Missing environment variable: {name}"
            )

        if secret:

            value = getpass(
                f"Enter {name}: "
            ).strip()

        else:

            value = input(
                f"Enter {name}: "
            ).strip()

    if not value:

        raise RuntimeError(
            f"{name} cannot be empty"
        )

    if secret and value.lower().startswith("bearer "):

        raise RuntimeError(
            f"Enter only {name}, without 'Bearer'"
        )

    return value


# ==========================================
# MAIN INGESTION PIPELINE
# ==========================================

def main():

    projects_dir = ROOT / "projects"

    # Prevent reconciliation from an incomplete checkout
    if not (ROOT / "index.html").is_file():

        raise RuntimeError(
            "Portfolio index.html not found"
        )

    if not projects_dir.is_dir():

        raise RuntimeError(
            "Portfolio projects directory not found"
        )

    # Discover portfolio documents
    files = [
        ROOT / "index.html",
        *sorted(projects_dir.rglob("*.html"))
    ]

    all_chunks = []

    print("\nExtracting portfolio documents...\n")

    # Extract and chunk every document
    for path in files:

        document = extract_document(path)

        chunks = chunk_document(document)

        if not chunks:

            raise RuntimeError(
                f"No content extracted from {path}. "
                "Aborting synchronization."
            )

        all_chunks.extend(chunks)

        print(
            f"{path.relative_to(ROOT)}: "
            f"{len(chunks)} chunks"
        )

    print(f"\nTotal documents: {len(files)}")
    print(f"Total chunks: {len(all_chunks)}")

    if not all_chunks:

        raise RuntimeError(
            "No content extracted"
        )


    # ======================================
    # LOAD AUTHENTICATION CREDENTIALS
    # ======================================

    api_key = load_credential(
        "CHAT_API_KEY"
    )

    account_id = load_credential(
        "CLOUDFLARE_ACCOUNT_ID",
        secret=False
    )

    cf_token = load_credential(
        "CLOUDFLARE_API_TOKEN"
    )

    print("\nCredentials loaded successfully.")
    print(f"Worker endpoint: {API_URL}")
    print(f"Vectorize index: {INDEX_NAME}")


    # ======================================
    # VERIFY TARGET INDEX
    # ======================================

    info = vectorize_api(
        account_id,
        cf_token,
        "info"
    )

    if info.get("dimensions") != 1024:

        raise RuntimeError(
            "Unexpected Vectorize index dimensions"
        )

    print("Vectorize connection verified.")
    print(f"Existing vectors: {info.get('vectorCount')}")


    # ======================================
    # GENERATE AND INDEX EMBEDDINGS
    # ======================================

    print("\nStarting ingestion...\n")

    total_batches = (
        len(all_chunks) + BATCH_SIZE - 1
    ) // BATCH_SIZE

    for i in range(
        0,
        len(all_chunks),
        BATCH_SIZE
    ):

        batch = all_chunks[
            i:i + BATCH_SIZE
        ]

        batch_number = (
            i // BATCH_SIZE
        ) + 1

        print(
            f"\nChecking batch "
            f"{batch_number}/{total_batches} "
            f"({len(batch)} chunks)..."
        )

        expected_metadata = {
            chunk["id"]: {
                "title": chunk["title"],
                "text": chunk["text"],
                "url": chunk["url"]
            }
            for chunk in batch
        }
        indexed_metadata = get_vector_metadata(
            account_id,
            cf_token,
            list(expected_metadata)
        )
        # A retry can reuse passages that are already current.
        pending = [
            chunk for chunk in batch
            if indexed_metadata.get(chunk["id"]) != expected_metadata[chunk["id"]]
        ]
        if pending:
            result = index_batch(pending, api_key)
            mutation_id = result.get("result", {}).get("mutationId")
            print(f"Waiting to verify upsert {mutation_id} for {len(pending)} chunks")
            pending_ids = [chunk["id"] for chunk in pending]
            wait_for_vectors(
                account_id,
                cf_token,
                pending_ids,
                {vector_id: expected_metadata[vector_id] for vector_id in pending_ids}
            )

        print(
            f"Verified {i + len(batch)}"
            f"/{len(all_chunks)} chunks"
        )

    print("\nAll portfolio chunks verified.")


    # ======================================
    # REMOVE OBSOLETE VECTORS
    # ======================================

    # This block must remain OUTSIDE the batch loop
    current_ids = {
        chunk["id"]
        for chunk in all_chunks
    }

    reconcile_index(
        account_id,
        cf_token,
        current_ids
    )


    # ======================================
    # SYNCHRONIZATION COMPLETE
    # ======================================

    print("\n" + "=" * 50)
    print("SYNCHRONIZATION COMPLETE")
    print("=" * 50)
    print(f"Documents: {len(files)}")
    print(f"Indexed chunks: {len(all_chunks)}")
    print(f"Vectorize index: {INDEX_NAME}")
    print("=" * 50)


if __name__ == "__main__":
    main()
