#!/usr/bin/env python3
"""
AERX WATER — Trusted Admin & ESP32 Device Custom-Claim Provisioner
-------------------------------------------------------------------
Run this script ONLY on your trusted local machine (never upload your
service account JSON key to GitHub, Vercel, or ESP32 firmware!).

Prerequisites:
    pip install firebase-admin

Usage:
    1. Download a service account JSON key from:
       Firebase Console -> Project Settings -> Service Accounts -> Generate New Private Key
    2. Set environment variable (PowerShell):
       $env:GOOGLE_APPLICATION_CREDENTIALS = "C:\\path\\to\\service-account.json"
    3. Run to grant Admin custom claim to an existing Auth user:
       python firebase/provision_admin.py --mode admin --email admin@yourdomain.com
    4. Run to grant scoped Device claim to the ESP32 Firebase Auth account:
       python firebase/provision_admin.py --mode device --email esp32-aerx001@yourdomain.com --device-id aerx_001
"""

import argparse
import os
import sys

try:
    import firebase_admin
    from firebase_admin import auth, credentials, db
except ImportError:
    print("Missing dependency: run 'pip install firebase-admin' first.")
    sys.exit(1)


def main():
    parser = argparse.ArgumentParser(description="Provision AERX WATER Firebase custom claims.")
    parser.add_argument("--mode", choices=["admin", "device"], required=True, help="Role to grant")
    parser.add_argument("--email", required=True, help="Firebase Auth email of the target account")
    parser.add_argument("--device-id", default="aerx_001", help="Device ID (for --mode device)")
    parser.add_argument("--name", default="AJAY", help="Admin display name (for --mode admin)")
    parser.add_argument("--username", default="ajay-aerx", help="Admin username/ID (for --mode admin)")
    parser.add_argument("--database-url", default=os.environ.get("FIREBASE_DATABASE_URL", "https://aerx-b535c-default-rtdb.asia-southeast1.firebasedatabase.app"), help="RTDB URL")
    args = parser.parse_args()

    cred_path = os.environ.get("GOOGLE_APPLICATION_CREDENTIALS")
    if not cred_path or not os.path.exists(cred_path):
        print("ERROR: Set GOOGLE_APPLICATION_CREDENTIALS to your service-account JSON path.")
        sys.exit(1)

    init_opts = {}
    if args.database_url:
        init_opts["databaseURL"] = args.database_url

    firebase_admin.initialize_app(credentials.Certificate(cred_path), init_opts or None)
    user = auth.get_user_by_email(args.email)

    if args.mode == "admin":
        auth.set_custom_user_claims(user.uid, {"admin": True, "role": "admin", "username": args.username})
        print(f"SUCCESS: Granted admin custom claim to {user.email} (UID: {user.uid}, ID: {args.username})")
        if args.database_url:
            db.reference(f"users/{user.uid}").set({
                "uid": user.uid,
                "name": args.name or user.display_name or "AERX Administrator",
                "username": args.username,
                "email": user.email,
                "status": "approved",
                "role": "admin",
                "createdAt": {".sv": "timestamp"},
                "approvedAt": {".sv": "timestamp"},
                "approvedBy": "provision_admin.py",
            })
            print(f"SUCCESS: Wrote approved admin profile at /users/{user.uid}")
        print("NOTE: User must sign out and sign back in for the new token claim to take effect.")
    else:
        auth.set_custom_user_claims(user.uid, {"deviceId": args.device_id, "role": "device"})
        print(f"SUCCESS: Granted deviceId='{args.device_id}' custom claim to {user.email} (UID: {user.uid})")
        print("NOTE: Update DEVICE_EMAIL and DEVICE_PASSWORD in esp32/aerx_water.ino.")


if __name__ == "__main__":
    main()
