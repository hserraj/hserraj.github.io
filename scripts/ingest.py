
import hashlib
import json
import os
import textwrap

from pathlib import Path
from getpass import getpass
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError
from bs4 import BeautifulSoup


ROOT = Path(__file__).resolve().parents[1]

BASE_URL = "https://hserraj.github.io"

API_URL = (
    "https://portfolio-assistant.hserraj75.workers.dev"
    "/admin/index"
)

CHUNK_SIZE = 1400
CHUNK_OVERLAP = 200
BATCH_SIZE = 10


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

    try:
        with urlopen(request, timeout=120) as response:
            result = json.loads(response.read())

    except HTTPError as e:
        error_body = e.read().decode(
            "utf-8",
            errors="replace"
        )

        # Avoid displaying the API key in error output
        error_body = error_body.replace(
            api_key, "[REDACTED]"
        )

        print("\n" + "=" * 50)
        print("API REQUEST FAILED")
        print("=" * 50)
        print(f"Endpoint: {API_URL}")
        print(f"HTTP Status: {e.code}")
        print(f"Reason: {e.reason}")
        print(f"Server response: {error_body}")
        print(f"Batch size: {len(batch)}")
        print("=" * 50)

        raise SystemExit(1) from None

    except URLError as e:
        print(f"\nConnection error: {e.reason}")
        raise SystemExit(1) from None

    if not result.get("success"):
        raise RuntimeError(result)

    return result


def main():
    files = [
        ROOT / "index.html",
        *sorted((ROOT / "projects").rglob("*.html"))
    ]

    all_chunks = []

    print("\nExtracting portfolio documents...\n")

    for path in files:
        document = extract_document(path)
        chunks = chunk_document(document)

        all_chunks.extend(chunks)

        print(
            f"{path.relative_to(ROOT)}: "
            f"{len(chunks)} chunks"
        )

    print(f"\nTotal documents: {len(files)}")
    print(f"Total chunks: {len(all_chunks)}")

    if not all_chunks:
        raise RuntimeError("No content extracted")

    # Read API key from environment or prompt
    api_key = os.getenv("CHAT_API_KEY", "").strip()

    if not api_key:
        api_key = getpass("Enter CHAT_API_KEY: ").strip()

    if not api_key:
        raise RuntimeError("API key cannot be empty")

    if api_key.lower().startswith("bearer "):
        raise RuntimeError(
            "Enter only the API key, without 'Bearer'"
        )

    print("\nAPI key loaded successfully.")
    print(f"Endpoint: {API_URL}")
    print("\nStarting ingestion...\n")

    for i in range(0, len(all_chunks), BATCH_SIZE):
        batch = all_chunks[i:i + BATCH_SIZE]

        batch_number = (i // BATCH_SIZE) + 1
        total_batches = (
            len(all_chunks) + BATCH_SIZE - 1
        ) // BATCH_SIZE

        print(
            f"Sending batch {batch_number}/{total_batches} "
            f"({len(batch)} chunks)..."
        )

        result = index_batch(batch, api_key)

        print(
            f"Submitted {i + len(batch)}"
            f"/{len(all_chunks)} chunks"
        )

    print("\nIndexing requests submitted successfully!")


if __name__ == "__main__":
    main()
