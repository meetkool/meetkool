#!/usr/bin/env python3
"""r2.py - upload, browse and link files in a Cloudflare R2 bucket.

Setup (once):
    pip install boto3
    export R2_ACCESS_KEY_ID=...          # from Cloudflare: R2 -> Manage API tokens
    export R2_SECRET_ACCESS_KEY=...
    # optional, defaults shown:
    export R2_ACCOUNT_ID=a38c83564ed0e6e0efef276e716ccf16
    export R2_BUCKET=testing
    export R2_PUBLIC_BASE_URL=https://mockpeer.me

Usage:
    python r2.py ls                         # top level: folders and files
    python r2.py ls videos/                 # what's inside the videos/ folder
    python r2.py ls -r                      # every object in the bucket
    python r2.py ls videos/ --links         # also print each file's public link

    python r2.py upload clip.mp4 videos/    # -> videos/clip.mp4
    python r2.py upload clip.mp4 a/b.mp4    # -> exactly a/b.mp4
    python r2.py upload ./photos photos/    # a whole folder, keeping subfolders

    python r2.py link videos/clip.mp4             # public link
    python r2.py link videos/clip.mp4 --signed 3600
        # temporary signed link (1 hour) that works even without public access
"""

import argparse
import mimetypes
import os
import sys
from datetime import timezone
from pathlib import Path
from urllib.parse import quote

try:
    import boto3
    from botocore.config import Config
    from botocore.exceptions import BotoCoreError, ClientError
except ImportError:
    sys.exit("boto3 is not installed. Run: pip install boto3")

ACCOUNT_ID = os.environ.get("R2_ACCOUNT_ID", "a38c83564ed0e6e0efef276e716ccf16")
BUCKET = os.environ.get("R2_BUCKET", "testing")
PUBLIC_BASE_URL = os.environ.get("R2_PUBLIC_BASE_URL", "https://mockpeer.me").rstrip("/")

# types Python's mimetypes table can miss; browsers need these to play/show files
for ext, mime in {
    ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
    ".mkv": "video/x-matroska", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav",
    ".webp": "image/webp", ".avif": "image/avif", ".svg": "image/svg+xml",
    ".woff2": "font/woff2", ".mjs": "text/javascript", ".json": "application/json",
}.items():
    mimetypes.add_type(mime, ext)


def client():
    key_id = os.environ.get("R2_ACCESS_KEY_ID")
    secret = os.environ.get("R2_SECRET_ACCESS_KEY")
    if not key_id or not secret:
        sys.exit("Set R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY first (see the top of this file).")
    try:
        # boto3 >= 1.36 adds checksums R2 does not need; only send them when required
        cfg = Config(signature_version="s3v4",
                     request_checksum_calculation="when_required",
                     response_checksum_validation="when_required")
    except TypeError:  # older boto3 without those options
        cfg = Config(signature_version="s3v4")
    return boto3.client(
        "s3",
        endpoint_url=f"https://{ACCOUNT_ID}.r2.cloudflarestorage.com",
        aws_access_key_id=key_id,
        aws_secret_access_key=secret,
        region_name="auto",
        config=cfg,
    )


def public_url(key):
    return f"{PUBLIC_BASE_URL}/{quote(key, safe='/')}"


def human(n):
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.0f} {unit}" if unit == "B" else f"{n:.1f} {unit}"
        n /= 1024


def as_folder(prefix):
    return prefix if not prefix or prefix.endswith("/") else prefix + "/"


def cmd_ls(s3, prefix, recursive, links):
    prefix = as_folder(prefix)
    params = {"Bucket": BUCKET, "Prefix": prefix}
    if not recursive:
        params["Delimiter"] = "/"
    folders = files = total = 0
    for page in s3.get_paginator("list_objects_v2").paginate(**params):
        for p in page.get("CommonPrefixes", []):
            folders += 1
            print(f"{'DIR':>10}  {'':16}  {p['Prefix']}")
        for obj in page.get("Contents", []):
            if obj["Key"] == prefix:  # the folder marker itself
                continue
            files += 1
            total += obj["Size"]
            when = obj["LastModified"].astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M")
            print(f"{human(obj['Size']):>10}  {when}  {obj['Key']}")
            if links:
                print(f"{'':10}  {'':16}  -> {public_url(obj['Key'])}")
    where = f"{BUCKET}/{prefix}" if prefix else BUCKET
    print(f"\n{folders} folder(s), {files} file(s), {human(total)} in {where}")


def upload_one(s3, path, key):
    ctype = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    # upload_file switches to multipart automatically for big files (videos)
    s3.upload_file(str(path), BUCKET, key, ExtraArgs={"ContentType": ctype})
    print(f"uploaded  {path}  ->  {key}  ({human(path.stat().st_size)}, {ctype})")
    print(f"          {public_url(key)}")


def cmd_upload(s3, src, dest):
    src = Path(src)
    if src.is_file():
        key = as_folder(dest) + src.name if (not dest or dest.endswith("/")) else dest
        upload_one(s3, src, key)
    elif src.is_dir():
        base = as_folder(dest)
        paths = sorted(p for p in src.rglob("*") if p.is_file())
        if not paths:
            sys.exit(f"{src} has no files.")
        for p in paths:
            upload_one(s3, p, base + p.relative_to(src).as_posix())
        print(f"\n{len(paths)} file(s) uploaded to {BUCKET}/{base}")
    else:
        sys.exit(f"No such file or folder: {src}")


def cmd_link(s3, key, signed):
    try:
        s3.head_object(Bucket=BUCKET, Key=key)
    except ClientError as e:
        if e.response.get("Error", {}).get("Code") in ("404", "NoSuchKey", "NotFound"):
            sys.exit(f"Not found in {BUCKET}: {key}")
        raise
    print(public_url(key))
    if signed:
        url = s3.generate_presigned_url("get_object", Params={"Bucket": BUCKET, "Key": key},
                                        ExpiresIn=signed)
        print(f"\nsigned link, valid for {signed} seconds:\n{url}")


def main():
    ap = argparse.ArgumentParser(description="Upload, list and link files in Cloudflare R2.")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("ls", help="list folders and files")
    p.add_argument("prefix", nargs="?", default="", help="folder to look inside, e.g. videos/")
    p.add_argument("-r", "--recursive", action="store_true", help="include everything in subfolders")
    p.add_argument("--links", action="store_true", help="print each file's public link")

    p = sub.add_parser("upload", help="upload a file or a whole folder")
    p.add_argument("src", help="local file or folder")
    p.add_argument("dest", nargs="?", default="", help="folder (ending in /) or exact object key")

    p = sub.add_parser("link", help="get the public link of an object")
    p.add_argument("key", help="object key, e.g. videos/clip.mp4")
    p.add_argument("--signed", type=int, metavar="SECONDS", help="also make a temporary signed link")

    a = ap.parse_args()
    s3 = client()
    try:
        if a.cmd == "ls":
            cmd_ls(s3, a.prefix, a.recursive, a.links)
        elif a.cmd == "upload":
            cmd_upload(s3, a.src, a.dest)
        else:
            cmd_link(s3, a.key, a.signed)
    except (ClientError, BotoCoreError) as e:
        sys.exit(f"R2 error: {e}")


if __name__ == "__main__":
    main()
