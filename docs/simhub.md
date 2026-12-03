# Sending the rpm to SimHub

Back to the [README](../README.md).

## SimHub (optional)

UDP output starts paused. Turn it on with **Send to SimHub (UDP)** at the bottom of the page, or
start with it on:

```sh
SIMHUB_UDP=on SIMHUB_HOST=192.168.1.50 npm start     # IP of the Windows PC running SimHub
```

| Variable | Default | |
|---|---|---|
| `SIMHUB_UDP` | off | `on` to start sending immediately |
| `SIMHUB_HOST` | `127.0.0.1` | where SimHub runs |
| `SIMHUB_PORT` | `20777` | SimHub's DiRT Rally 2.0 UDP port |
| `HTTP_PORT` | `8777` | the page |
| `HTTP_HOST` | `127.0.0.1` and `::1` | the page and its control socket answer on this computer only (both local addresses, so `localhost` always reaches this server); `0.0.0.0` opens them to the network |
| `SEND_HZ` | `60` | packets per second to SimHub at least, while the rpm is fresh |
| `MAX_HZ` | `250` | each new rpm is forwarded as it arrives, up to this rate (`60` if SimHub minds) |
| `RPM_DIVISOR` | `9.5493` (30/π) | the game sends engine speed in radians per second, and so does the server: SimHub gets the same values as from the game. Not rpm / 10, as is often said: that is 4.7% off |

The rpm (the detector on the tach: **combined** by default), the gear and the idle and redline settings
go from the detection worker straight to the server, and from there to SimHub as each one arrives.
The page's main thread is not in that path (Chrome slows it down when the tab is hidden), and there is
no waiting for a 60 Hz tick (which cost 8 ms on average).

The combined rpm describes the moment 30 ms ago: it is read that far back on the path through the
detectors' readings, where it is right more often (92% of the time on the real cars, against 89%
for the newest value). **Look-back** in the page's settings sets it; 0 sends the newest value.

**The car's name in SimHub.** The game sends no car name or id: only one packet type (264 bytes),
and nothing in it is the car's but its max rpm, idle and gear count (checked on all the recordings).
SimHub tells DR2 cars apart by those three, and names them from its own list. So the server sends
them as the game does: the gear count the page has (6 before, whatever the car), and for a known car
its own float32s bit for bit (`src/dr2-game-values.json`, from the recordings' raw packets: `npm run
game-values`; rpm ÷ 30/π gives the game's bits for only 81 of the 104 values). Picked or recognised in
the page, with idle, redline and gears left as the car's, the car should read in SimHub as with the
game itself (not tried yet: it needs SimHub). Six pairs send the same values in the game, and SimHub
cannot tell them apart either: S1 EKS RX = Polo R Supercar, M2 = Evo VI, 131 Abarth = WRX STI NR4,
Delta S4 = 208 R2, Evo X = 208 R5 T16, Fabia R5 = Polo GTI R5. To see what SimHub makes of the PC
game's own packets: `npm run listen -- --relay <SimHub's IP>` forwards them unchanged.

On the Windows PC: select **DiRT Rally 2.0** in SimHub (it may say telemetry is "not configured",
because it can't find the game's config file there; that doesn't matter), allow inbound UDP 20777 in
Windows Firewall, then open any dashboard with a rev counter. The page sends redline and idle too,
so shift lights scale to your settings.

If SimHub shows nothing: run `npm run listen` on that machine with SimHub closed (both can't hold port
20777). If it prints RPM, the bridge works and the problem is on SimHub's side. Untested: if SimHub
insists the game isn't running even though packets arrive, it may be checking for the game's process.
Tools that fake DR2 telemetry for other games have shipped a stand-in `DirtRally2.exe` for this reason.

If the page says **not found**, or the server stops with "port 8777 is already in use": another
copy is still running (often from an earlier folder). `lsof -nP -iTCP:8777 -sTCP:LISTEN` shows it;
`kill` its PID.

## Gear and speed from the HUD

With **HUD video** on (setup.md, "HUD video"), the packets carry the rpm, gear and speed the game's
instrument cluster shows, while it is read: the speed (field 7, m/s) is the HUD's, the driven wheels'
(as a real car's speedometer: it reads above the car's own while the wheels spin). Without it the
speed field is 0, as before.

