# Running `prmptd-daemon` as a Supervised Local Service

Set `PRMPTD_PID_FILE` to enable PID-lock protection against duplicate instances (`EADDRINUSE`).

## Linux (`systemd` user service)

`~/.config/systemd/user/prmptd.service`:

```ini
[Unit]
Description=prmptd local prompt-scoping daemon
After=network.target

[Service]
ExecStart=/usr/bin/node /path/to/prmptd/packages/daemon/dist/server.js
WorkingDirectory=/path/to/prmptd
Environment=PRMPTD_HOST=127.0.0.1
Environment=PRMPTD_PORT=4318
Environment=PRMPTD_PID_FILE=%t/prmptd.pid
Environment=PRMPTD_LOG_FILE=%h/.local/state/prmptd/daemon.log
Restart=on-failure

[Install]
WantedBy=default.target
```

Enable with: `systemctl --user enable --now prmptd.service`

## macOS (`launchd`)

`~/Library/LaunchAgents/com.prmptd.daemon.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key><string>com.prmptd.daemon</string>
    <key>ProgramArguments</key>
    <array>
      <string>/usr/local/bin/node</string>
      <string>/path/to/prmptd/packages/daemon/dist/server.js</string>
    </array>
    <key>RunAtLoad</key><true/>
    <key>KeepAlive</key><true/>
  </dict>
</plist>
```

Load with: `launchctl load ~/Library/LaunchAgents/com.prmptd.daemon.plist`

## Windows (Task Scheduler)

Create a logon task pointing at `node.exe` with arguments `d:\Code\Prmptd\packages\daemon\dist\server.js` and start-in directory `d:\Code\Prmptd`, setting `PRMPTD_PID_FILE=%LOCALAPPDATA%\prmptd\daemon.pid`.
