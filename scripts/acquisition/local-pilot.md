# Private read-only pilot

Launch against a **closed** rehearsal directory after its writer has finished. Use the same Node installation and dependencies as the application and a private, persistent directory outside the checkout. The first launch copies the database under a shared lock and prepares a clean app tree with synthetic Distributed Sites fixtures. Subsequent launches reopen that copy. To refresh to a newer database or code version, launch into a new private directory.

```sh
python3 scripts/acquisition/local_pilot.py --verified-db "$REHEARSAL" --private-dir "$LOCAL_PILOT" --port 4781
```

Open `http://127.0.0.1:4781/acquisition`. The generated `Pilot-Login.txt` inside the private directory contains the username and random password and is mode 0600. Keep that file on the same computer. The app accepts traffic on IPv4 loopback only and reads PGlite in the Next process. The database has no network or Unix-socket listener. The reader can inspect original evidence. The SQL session runs read-only, and the HTTP listener accepts only acquisition reads, local sign-in and sign-out. The local layout uses system fonts. The source checkout's installed dependencies must remain available while this copy is in use.

```sh
python3 scripts/acquisition/verify_local_pilot.py --private-dir "$LOCAL_PILOT" --port 4781
```

The verification signs in locally, reads every queue page and samples original source details. It checks anonymous denial and denies write requests. Its report contains counts and access flags. Use the generated `Launch-Pilot.command` to start the same local pilot and `Stop-Pilot.command` to request a clean shutdown. A foreground service also accepts Ctrl-C. Login credentials persist across restarts; sessions are renewed on each launch.
