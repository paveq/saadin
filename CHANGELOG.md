# Changelog

Every user-visible change in Säädin since it was forked from upstream Faikout, newest first. As required by GPL-3.0 §5(a), this is the dated record of how Säädin differs from Faikout. [README.md](README.md#changes-from-faikout) has a summary.

## 2026-12-25

- After a start with the outdoor temperature not known yet, target control begins as soon as the first outdoor reading is below `cold.enter` also when the room reading comes later than it, as it may after a power cut: with the room reading, or when the defrost under way then is over. The controller used to stay in demand control for `cold.hold` then.

## 2026-12-23

- The heating log is at `/graph.pb`, as protobuf (`ESP/main/heatlog.proto`), in place of `/graph.json`. The device sends its packed hours as they are, in one pass over the log, where `/graph.json` went over it once for each of its 25 columns and wrote out every value: far less work for the web server, which answers one request at a time. It is gzipped as `/graph.json` was, takes `span` and `since` as it did, and may start a little before the first sample asked for, at the start of the hour that holds it. It stops when the client goes away, where `/graph.json` went on through the whole log, each part of the reply waiting up to 5 s to be sent, while other pages of the device waited for it.
  - The graph page reads `/graph.pb`, with protobuf.js (its minimal build, 8.8.1, BSD-3-Clause) served after d3 in `/graph.js`, which is some 11 kB more gzipped, 8.5 kB of it protobuf.js. It draws exactly what it drew from `/graph.json`, and holds the log in typed arrays, much less memory for a log of weeks.
  - The page has all of the log, its oldest part too, which `/graph.json` left out. Should the oldest hours make way while the page is being sent the log, it starts after them.
  - A reply is the log as it was when the device began it, however long it takes to send: a sample kept meanwhile is in the next reply, and no sample is later than the reply's time. When it begins a reply the device copies the samples not packed yet, for which the reply takes 11.5 kB more while it is sent (2.9 kB on a board without PSRAM), and it sends the packed hours from the log as they are. A refresh holds the log once.
  - A reply that starts before the first sample asked for keeps those samples: the 12 hours loaded at first may be up to an hour more, and stay so as a refresh moves them on.
  - Choosing another range while the page is loading, or a refresh that comes meanwhile, stops that load: the device no longer goes on sending a reply nobody wants.
  - *Saved log* takes a saved `/graph.pb` too, as well as the JSON of `/graph.json` and of the heat-review skill.
  - The graph preview tool sends a saved log where the page asks for `/graph.pb`, and with `--live` passes the device's `/graph.pb` through, or its `/graph.json` from firmware without it. `--pull` takes `/graph.pb` too and saves the JSON that the heat-review skill saves; it reads the reply with the `protobuf` package, as `pull.py` does, so it runs with `uv run --script`.
  - `/graph.json` is gone. A reader of it can read `/graph.pb` with `heatlog.proto`, or with the heat-review skill's `graphpb.py`, which gives the JSON `/graph.json` gave.
  - The heat-review skill's `pull.py` takes the log from `/graph.pb` and saves it as before, in the form of `/graph.json`; from older firmware it takes `/graph.json`. It runs with `uv run --script` now, which gets it the `protobuf` package.
- A value that stays as it is in the heating log for more than 128 samples (32 minutes) takes three bytes packed where it took two, so that a packed hour is protobuf as it is. The log holds a few percent less at most.

## 2026-12-22

- The heating log holds weeks, not 5 days, in the same memory. The newest hour is held as it was, and each hour before it packed: every value as its change from the sample before, and a value that stays as it is in two bytes however long it stays. A sample then takes 6 to 9 bytes in place of 48. Measured on logs of a real device, the 1.4 MB a board with PSRAM gives the log hold about 5 weeks of target control or 3 to 4 weeks of demand control. Nothing is rounded: what the graph page and `/graph.json` get is what was logged.
  - When the log is full the oldest hour makes way, where it used to be the oldest sample.
  - `/graph.json` and the graph page get all of the log but its oldest part, as much as the next hour would take if it packed as large as it can. That much is still held when the next hour is packed, however many hours make way for it, so none of a reply goes while it is sent and the page's oldest sample does not jump on and back. It is 1.3% of the log with PSRAM, and a third of it without.
  - Boards without PSRAM keep some 8 hours in the memory that held 1.5 hours, packed 15 minutes at a time.
  - The graph page has *2 weeks* and *1 week* under *Show*, hidden like the rest while the log is shorter. *All* of a log of weeks is a large download; the page still loads the last 12 hours at first.
  - As before, the log is lost when the device restarts.
- The heating graph reads better in target control:
  - Target control is no longer shaded in every strip, only on the strip of the whole log at the top. The strips shade what is out of the ordinary: defrosts, the hold after one, the rest after a defrost loop, heating off and no room reading.
  - *Setpoint wanted and given* is split in two. The Setpoint strip has only the setpoint asked for and the setpoint given. A new strip below, *Setpoint parts*, has what the setpoint asked for is made of, as three lines on one scale: the proportional part, the integral from the room, which is what the room error has made of the integral, and the feed-forward, which is what `cold.ff` has moved it by. It takes the place of the *Proportional* and *Feed-forward* strips. The integral's two parts are each drawn as the change since the left edge of the range shown, so both start from 0 there and move as the range does.
    - The line of the integral from the room stays level through a change of weather when `cold.ff` is right. When it moves the same way as the feed-forward line, `cold.ff` is too low; the other way, too high.
    - The feed-forward line is level in steady weather, and is drawn only when `cold.ff` has moved something.
  - The outdoor temperature has a strip right below them.
  - The unit's own room reading has a strip of its own in *Air side*. Beside the liquid temperature a defrost flattened it.
  - Quiet outdoor, in target control, and the fan setting each have a band, as the demand level has, when they change in the log loaded.
  - A log of target control alone names the heat group *Heat given*, and the effective target is drawn only where the curve has moved it away from the target.
- *The range shown, summed up* starts with figures for the range: electricity and heat in kWh, the COP with the defrosts counted in, the defrosts and their share of the time, the mean outdoor temperature, and the mean of the room less the target.
- A new chart there, *Time between defrosts by outdoor temperature*, has one dot for each defrost cycle. In *Integral by outdoor temperature* later hours are darker and each hour is joined to the next, which shows the integral running behind the weather.
- The graph no longer lists a heat request and a heat target for a log of target control alone: the sample in which the controller stopped still had the means of what ran before it.

## 2026-12-20

- The time `cold.ff` averages the outdoor temperature over is a setting, `cold.ffavg`, 180 min by default as it was. A shorter time moves the setpoint asked for sooner when the weather turns, and lets more of a short swing in the outdoor temperature through. 0 takes the outdoor temperature as the controller has it, which is averaged over half an hour. When it is changed the average goes on from where it is, at the new pace.

## 2026-12-17

- The target curve can be switched off and on: a new setting `auto.curveon`, on by default, which is the *Target curve* switch on the main settings page. Off, the target is `auto.t` with no offset by outdoor temperature, and the points in `auto.curve` are kept for when it is switched on again. The points are now *Target curve points*, shown while the switch is on.
- The heating graph shows what `cold.ff` does, and helps to set it.
  - A new strip, *Feed-forward*, under *Proportional* in *Setpoint wanted and given*: what the outdoor temperature has moved target control's integral by, since target control began or the device restarted. It is there only when `cold.ff` has moved something. The heat log has it in its `scale` column while in target control, in 0.001 °C, where it had nothing; a reader of `/graph.json` that took `scale` for heat per watt in every state must leave it out in target control.
  - *Integral by outdoor temperature* draws the line that fits its dots best, once there are 12 hours or more over 3 °C or more of weather, and names the slope in °C of setpoint per °C colder, a figure for `cold.ff`: a slope above `cold.ff` says raise it, one below says lower it. After a quick change in the weather it lies between `cold.ff` and what the house asks for, so with `cold.ff` at 0 it reads low.
  - The Outdoor strip draws the outdoor temperature the controller acts on, which is the unit's reading averaged over half an hour and held through a defrost and the hold after it. It used to draw the reading itself, which jumps by a few degrees in every defrost. The heat log still has the reading.
- The heating graph draws target control's integral as the controller has it, to 0.001 °C. It used to work the integral out from the setpoint asked for, the effective target and the average room, each logged to 0.01 °C, which left it about 0.02 °C of noise, as much as the integral moves in an hour. The proportional part is now the setpoint asked for less the integral, and steadier for it.
  - The heat log has the integral in its `deficit` column while in target control, in 0.001 °C, where it had nothing. The log takes no more memory. A reader of `/graph.json` that takes `deficit` as Wh must leave it out while the state is target control.
  - A saved log from older firmware is drawn as before.
- Target control can follow the weather: a new setting `cold.ff`, the °C the setpoint asked for rises per °C it gets colder outside, 0 (off) by default. A colder day needs a higher setpoint, but the room shows that only hours later, so the PI loop alone ran behind a change in the weather: with a thaw the room stayed a few tenths of a degree over the target for half a day while the integral caught up. With `cold.ff` set, the integral moves with the outdoor temperature as it changes, and the room error only trims what is left.
  - It works on the outdoor temperature averaged over 3 hours. The jump of the unit's outdoor reading in a defrost does not reach it.
  - In steady weather it changes nothing. Nothing jumps when `cold.ff` is changed or at a restart, and `cold.min` and `cold.max` hold as before.
  - A value to start from is 0.15. The slope of *Integral by outdoor temperature* on the graph page shows what a house asks for.

## 2026-12-15

- Target control's integral adds up how far the room itself is under the target, not the average room. The average (`cold.avg`) is there to keep the defrost dips out of the proportional part; under the integral, which averages by adding up, it only made the integral `cold.avg` late. The proportional part is on the average room as before.
  - With the same settings the loop answers a little sooner: it now does what the old rule did with `cold.kp` and `cold.ti` both multiplied by 1 + `cold.avg` / `cold.ti`, which is 2.4 and 660 min for `cold.kp` 2, `cold.ti` 540 min and `cold.avg` 120 min. `cold.kp` and `cold.ti` keep their defaults. For the old behaviour, make `cold.ti` shorter by `cold.avg` and `cold.kp` lower by as large a share: 1.6 and 420 min in place of 2 and 540 min, with `cold.avg` 120 min.
  - `cold.avg` now changes the proportional part only.
- `cold.avg` is 180 min by default (was 120). With the integral no longer on the average, a longer average does not slow it, and the proportional part follows the defrost dips less, for fewer setpoint changes and fewer of them back and forth. A device on which `cold.avg` was set keeps that value: set it to 180 for the new default.

## 2026-12-14

- The heating graph shows target control's PI loop in a new group, *Setpoint wanted and given*, shown when the log has target control in it: the setpoint asked for, its integral and the setpoint the unit was given, with the proportional part (`cold.kp` times the effective target less the average room) and the unit's own room reading less the setpoint in strips below. A change of `cold.kp` or `cold.ti` is marked as one of `pid.kp` or `pid.ti` is.
  - The Room strip is back to the room: room, target, effective target and average room. The two setpoint lines moved to the new group.
  - In target control the graph no longer draws the heat request, which is a placeholder there.
  - *The range shown, summed up* has two new charts when the range has target control in it: *Average room less target*, the share of the time in bins of 0.1 °C, and *Integral by outdoor temperature*, one dot per hour. *Power at each demand level* is shown only when the range has demand control in it.
  - The heat log has `cold.kp` (in 0.01) and `cold.ti` in its `kp` and `ti` columns while in target control. Logs from older firmware have neither there, and show no integral or proportional part for target control.
- Target control moves the setpoint with a PI loop on the average room, in place of the band. A house answers a setpoint change only in small part at once and mostly over many hours, so the band rule kept stepping until the average was back in the band, by which time the setpoint was well past what the house needed, and then did the same the other way.
  - The setpoint asked for is `cold.kp` (2) °C for each °C the average room is under the target, plus an integral with an integral time of `cold.ti` (540 min, 0 for none). The setpoint follows it in steps of 0.5 °C, once it is more than 0.35 °C away, one step per `cold.dwell` at most however far away it is, never during a defrost and not up in the hold after one. It starts at `cold.set`, as before, and the integral with it.
  - While the setpoint is held at `cold.min` or `cold.max`, the integral does not run on past it, so the setpoint comes off the limit as soon as the room turns.
  - New defaults: `cold.avg` 120 min (was 180), `cold.dwell` 60 min (was 180). A device on which `cold.avg` or `cold.dwell` was set keeps that value: set them to 120 and 60 for the new defaults.
  - `cold.band` is gone. `cold.kp` and `cold.ti` are back, with new meanings and defaults.
  - The integral is kept over a restart with the setpoint and the average. A target control state kept over a restart by older firmware is not resumed.
- The heating graph no longer draws the target control band, and `/graph.json` no longer has `band`. In target control the Room strip has the setpoint the PI loop asks for, before the 0.5 °C steps, as a dashed line. The heat log carries it in the `heattarget` column while in target control, in 0.01 °C as the average room is in `integral`.

## 2026-11-27

- Target control keeps its setpoint within `cold.min`…`cold.max`, two new settings, 21.5 and 25 °C by default. It used to range over all of `t.min`…`t.max` (16…32 °C), which still apply. When the unit gives all it has and the room is still under the target, a higher setpoint heats no more, and the setpoint used to climb on to 32 °C and then take hours per degree to come back down once the weather eased, with the room over the target meanwhile.
  - The defaults suit a target (`auto.t`) of about 22…24 °C, as the room runs about 0.5…1 °C over the setpoint. With a lower target, lower `cold.min`, or the room stays over the target in target control; with a higher one, raise `cold.max`.
  - The limits are taken to the nearest 0.5 °C.
  - `cold.set` outside the limits starts at the nearer one. A limit changed past the current setpoint moves the setpoint at once.

## 2026-11-25

- Target control keeps quiet outdoor on down to `cold.quiet` (−5 °C by default) outside, and turns it off below that, so the unit runs gentler and defrosts less often in the mild cold, and still gives all it has in the real cold. It comes back on 0.5 °C above `cold.quiet`. Set `cold.quiet` at or above `cold.exit` to keep the old behaviour, quiet outdoor always off. The status line shows QO in target control when it is on.
- The heating graph shows target control at a glance. In the Room strip, while target control runs: the band the average room is kept in (the effective target ± `cold.band`, shaded), the room averaged over `cold.avg`, and the setpoint it steps. All three are shown by default; the setpoint outside target control is no longer drawn, as demand control holds it fixed. `/graph.json` has a new field `band`, `cold.band` in 0.01 °C.
- Cold mode is now **target control**, and it is used much more: from +2 °C outside down (`cold.enter`, was −15 °C), back to demand control above +5 °C (`cold.exit`, was −10 °C). Around freezing the unit defrosts often, and demand control coped badly with that, while the unit on its own setpoint does not. Demand stays at 100% and quiet outdoor off, as before; it was never full power, the unit's own thermostat decides.
  - The setpoint is no longer moved by a PI loop. The room is averaged over `cold.avg` (3 hours); when the average is more than `cold.band` (0.4 °C) above or below the target, the setpoint steps 0.5 °C down or up, and then waits at least `cold.dwell` (3 hours) before the next step, also after entering target control. A single defrost moves the 3-hour average by a few hundredths of a degree, so it does not bring a step on.
  - `cold.kp`, `cold.ti` and `cold.rate` are gone. The PI loop sampled the room at the moment of each step, so a defrost dip times `cold.kp` moved the setpoint: in a replay of 165 hours of the unit on its own setpoint, about 11 setpoint changes a day and a setpoint between 19 and 23.5 °C. The average and the band make 1-3 a day.
  - The graph shows the average room where it showed the setpoint integral, the status line says "Target control", and the integral in the status (`ctl_i`) is the average room in target control. A target control state kept over a restart by older firmware is not resumed.
- When heating control starts (`auto.e` turned on, or the unit switched on in heat) with the outdoor temperature already below `cold.enter`, it now goes into target control (COLD) at once. It used to start in demand control and wait `cold.hold` (60 min by default) before switching, and after a restart of the device that wait always ran in full, as the device had no outdoor reading from before it.
  - If the unit has not reported the outdoor temperature yet when heating control starts, its first reading decides the same way.
  - `cold.hold` still applies to moving between demand control and target control once heating is running.

## 2026-11-20

- Fixed: the device restarted when the heating graph page was opened, on boards with PSRAM. Gzipping `/graph.json` needs more stack than the web server's task had, so that task now has 12 KB on those boards (it was 6 KB). A firmware update that had not been confirmed yet was rolled back by that restart.
- The heating graph page opens much sooner. It loads the last 12 hours of the log at first, in place of all 5 days (about 3 MB, which took half a minute), and *Refresh* now fetches only the samples kept since the last one loaded, in place of the whole log each time.
  - *All*, or a range longer than is loaded (*1 day*, *3 days*), loads that much of the log. The page opens showing the last 12 hours; `/graph?span=all` opens it on the whole log.
  - `/graph.json` still gives the whole log. New: `/graph.json?span=S` gives the last S seconds and `/graph.json?since=N` the samples from number N on. A reply has three new fields: `seq`, the number of its first sample, `begin`, the number of the oldest sample the device holds, and `boot`, which changes when the device restarts.
  - `/graph.json` is gzipped when the client accepts that (browsers do, `curl --compressed`), on boards with PSRAM. The log is about a tenth the size that way.

## 2026-11-16

- When heating comes on again after it was off, demand control now carries on with the integral it had when heating went off, in place of starting from the heat of the lowest demand level. Heat from elsewhere (an oven, a sauna, guests) can turn heating off for a while. Once that heat was gone the house needed what it needed before, but the integral had to climb back from the lowest level, and the room could sit under the target for hours meanwhile.
  - Demand starts at the level which that integral calls for, by the heat per watt the controller has learnt, where it used to start at the lowest level. The heat deficit starts from nothing, as before.
  - The same goes for the rest after a defrost loop (`defrost.watchdog`).
  - The integral is also kept over a restart of the device while heating is off.
  - In mild weather, where heating goes off because even the lowest level is too much, the integral is already low when heating goes off, so little changes.

## 2026-11-12

- The heating controller now carries on where it was after a restart of the device, in place of starting again in demand control at `demand.start` (60%). It keeps its state (demand control, cold-weather mode or heating off), the demand level, the integral, the learnt heat per watt, the heat deficit and, in cold-weather mode, the setpoint, in memory that survives a restart but not a power cut. Minimum times and holds start again. It starts afresh as before after a power cut, after more than 30 minutes, when it was off or had no room reading before the restart, or when what it kept no longer fits the settings. The reason for the change says "resumed after restart", or why it did not resume; the web status line shows "resumed after restart" for 10 minutes, and the status JSON has `ctl_resumed`. Nothing is written to flash.
- The heating graph is drawn anew, as strips stacked on one time axis in place of four charts with up to three scales each. Each strip has one scale and all are the same width, so a defrost lines up down the page.
  - The strips are in five groups. *Room*: room temperature, target and effective target, and the outdoor temperature, which is now always shown. *Heat wanted and given*: heat request, integral, heat target, the demand level as the heat it is taken to give, heat output and its 2 hour mean, and the heat deficit. *Compressor side*: the demand level, power with the level's watts in `demand.table`, and compressor frequency. *Air side*: liquid temperature, the unit's room reading and fan speed. *Efficiency*: COP and its 6 hour mean.
  - The demand level is shown by name (`95`, `100q`, `100`) in a band, in place of the demand % line, which could not tell 100% with quiet outdoor from plain 100%.
  - There is one room temperature line, the reading as the controller sees it after `auto.smooth`. The raw reading is still in `/graph.json` as `room`.
  - Three new charts sum up the range shown: the power drawn at each demand level against `demand.table`, the COP of each defrost cycle by outdoor temperature, and the room temperature through each defrost.
  - A strip at the top shows the whole log: drag across it to choose the range. On the strips, a drag now pans (it used to zoom in on the range dragged across, with shift+drag to pan), ctrl+scroll or a pinch zooms as before, and a double-click shows the whole log.
  - Moving the pointer over a strip shows the values at that moment in every legend, and the state, demand level, fan setting, kp and ti in a line above the strips, in place of the tooltip.
  - *Refresh* now loads the log again without reloading the page, and keeps the range shown, a zoom made by dragging included.
  - *Saved log* shows a `/graph.json` file saved earlier in place of the device's log.
  - `/graph.json` has a new field `table`: the demand table in use, as `demand.table` is written.
  - The page is now drawn with [d3](https://d3js.org) 7.9.0 (ISC licence), built into the firmware, in place of Chart.js, chartjs-plugin-zoom and Hammer.js. The firmware is about 15 KB larger.
- Demand control now works on heat, not electrical power. The PI loop's output, now called the heat request (was heat wanted), is in watts of heat. Every second the controller adds the heat request less the estimated heat output to the heat deficit, and steps demand between the levels around the heat request so that the deficit stays near nothing. Before, it used the highest level whose watts in `demand.table` were at or below the heat wanted, so with the big gaps at the top (95% → 100% with quiet outdoor → plain 100% draw about 680 → 1350 → 3000 W) the room had to stay off target for hours before demand moved a level.
  - Heat not given during a defrost and the hold after it is made up over the next two hours or so: it is added to the heat request to give the heat target, so more defrosts mean more heat between them.
  - `pid.kp` is now watts of heat per degree, and its default is 900 (was 300 electrical watts). **A device with its own `pid.kp` keeps the number, which is now about a third as strong: multiply it by 3.**
  - New setting `demand.cop` (default 3.0): heat per watt of `demand.table`, roughly. The controller learns the real figure from the heat output estimate. Without the estimate (`fan.flow` blank) it uses the table's watts times `demand.cop` as the heat given.
  - Expect more demand changes in cold weather than before, at most one per `demand.rate`.
  - The second chart of the heating graph now has the heat request (as before, under its new name), the heat target, the 2 hour mean of the estimated heat output and the heat deficit, in place of the power; the proportional part is on the same axis as the rest. The fourth chart has the heat per watt of the demand table that the controller has learnt. `/graph.json` has the new columns `deficit`, `heattarget` and `scale`. The log now takes about 1.4 MB of PSRAM (was 1.3 MB).
  - The `info/<host>/heatctl` message has `deficit`. `ctl_heatw` and `ctl_i` in the status JSON are now watts of heat, and the Home Assistant sensor for `ctl_heatw` is now named "Heat request". The names `ctl_heatw` and, in `/graph.json`, `heatw` are unchanged.
- The rest after a defrost loop (`defrost.watchdog`) now sets the indoor fan to auto, whatever `idle.fan` is. When heating resumes, the fan for that state (`demand.fan` or `cold.fan`) is set again; if that is *Leave*, the fan stays on auto.
- The outdoor temperature the heating controller uses is now held still for the hold after a defrost (`defrost.hold`) too, not only during the defrost, and a fan set by outdoor temperature does not change in that hold. The unit's outdoor reading spikes right after a defrost, which could change the fan and then keep it for `fan.hold`. A change of state (to idle, demand or full power) still sets that state's fan at once. With `defrost.hold` at 0 there is no hold, so nothing is held.
- The mean COP on the heating graph is now over the last 6 hours instead of the last hour. It still shows once there is half an hour of samples.

## 2026-11-11

- Heating control can set the fan by outdoor temperature. `demand.fan`, `idle.fan` and `cold.fan` have a new choice *Outdoor*, which takes the fan from the new settings `demand.fanmap`, `idle.fanmap` and `cold.fanmap` (`outdoor:fan,...`, for example `-5:5,0:4,5:3`). Each fan is then kept for `fan.hold` (default 60 minutes) at least, so it does not flap. `demand.fan` now defaults to *Outdoor*, with the map `-20:4,-6:3,1:2,7:1`: fan 4 below −6 °C, 3 from −6 °C, 2 from 1 °C and 1 from 7 °C. It used to default to leaving the fan alone; set `demand.fan` to *Leave* for that. `cold.fan` now defaults to fan 4 and `idle.fan` to auto, also in place of leaving the fan alone.
- The heating graph keeps 5 days instead of 3 on boards with PSRAM, which takes about 1.3 MB of it, and has a *3 days* range button.
- Heating control now turns heating off (idle) only when demand is already at its lowest level. It used to do so from any level once the room was `idle.over` above the target, so a short overshoot at high demand in cold weather could switch heating off for `idle.min` and restart it from the lowest level.
- The heating graph can refresh itself: choose 15 s, 30 s, 1 min or 5 min under Refresh (off by default), or give another interval in the address (`/graph?refresh=120`). A refresh keeps the range chosen with the All / 1 day / 12 h / 3 h buttons.
- The heating graph now keeps one sample every 15 seconds instead of every 30, still for 3 days, which takes about 760 KB of PSRAM (was 380 KB). Boards without PSRAM keep 1.5 hours instead of 3, so the log uses the same memory there. Loading the graph no longer needs a second copy of the whole log in memory.
- The heating graph has a fourth chart with the estimated heat output and COP (each sample's, and the mean over the last hour with defrosts counted in). The estimate uses the indoor fan speed, the unit's own room reading and the liquid temperature; the new setting `fan.flow` gives the air flow at each fan speed; its default is for a Perfera 40 and needs adjusting for other models. The third chart now also shows the indoor fan speed the unit reports and the unit's own room reading. `/graph.json` has the new columns `fan`, `intake` and `heatout`. The tooltip and `/graph.json` (`fanset`, `quiet`) also give the fan setting and whether quiet outdoor is on, so 100% with quiet outdoor can be told from plain 100%. The log now takes about 380 KB of PSRAM (was 310 KB).
- Fixed the settings page failing to save with "Tag too long". The `defrost.watchdog` switch, added on 2026-11-10, has a name long enough to trip a length check in the settings form.
- New setting `defrost.holdmax` (default 100%): the highest demand in the hold after a defrost. 100 means 100% with quiet outdoor, so a unit that was at 100% with quiet outdoor before a defrost now stays there afterwards. It used to drop to 95% for the hold. Plain 100% is still not used in the hold. Set `defrost.holdmax` to 95 for the old behaviour.

## 2026-11-10

- Fixed a memory leak (about 1–3 KB) each time the settings page's "Save settings" or "Upload settings" button is used.
- The default `demand.table` is now `40:270,50:340,60:400,70:465,75:500,80:530,85:570,90:605,95:640,100q:1510,100:2470` (was `40:220,50:280,60:350,70:400,80:520,85:580,95:640,100q:1510,100:2470`). The lower levels match what the unit draws, and 75% and 90% make the steps more even, so the controller no longer sticks at 70% because 80% looks 120 W away. A device with its own `demand.table` keeps it.
- The defrost-loop watchdog (heating off for `defrost.rest` after more than `defrost.loops` defrosts in `defrost.window`) is now off by default. Turn it on with the new `defrost.watchdog` setting. With the old defaults it also fired on normal defrosts every 27 minutes around −2 °C, turning heating off for 15 minutes.
- `auto.smooth` now defaults to 0 (no room temperature smoothing) instead of 300 s. A sensor that reports in 0.01 °C steps barely flickers, so smoothing only added lag. A device that never changed `auto.smooth` switches to no smoothing on update; one with its own value keeps it.
- The heating graph now keeps one sample every 30 seconds instead of one a minute, still for 3 days. Boards without PSRAM keep 3 hours instead of 6, so the log uses the same memory there.
- During the hold after a defrost, the heating integral now keeps running. Demand (or the setpoint in cold-weather mode) still does not go up until the hold ends. Before, the integral was frozen during the hold too, so it learned slowly when defrosts were frequent.
- `pid.ti` and `cold.ti` of 0 now turn the integral off (P only), so the proportional gain can be tuned on its own. Before, 0 meant an integral time of one second. The Home Assistant "Heating integral time" number now goes down to 0.
- New heating graph page, `/graph`, linked from the bottom of the main page, above Settings. It shows up to the last 3 days of room temperature (raw and smoothed), target, effective target, setpoint, outdoor temperature, heat wanted and its integral and proportional parts, power, demand, liquid temperature and compressor frequency, with shading for heating off, cold weather, no room reading, defrosts and the hold and rest after them. Changes of kp or ti are marked, to help tune the demand controller. The device keeps one sample a minute in memory, 3 days of them (6 hours on boards without PSRAM), until it restarts. The charts zoom and pan together: drag across a chart to zoom in on that range, or ctrl+scroll, and shift+drag to pan; on a phone, pinch and drag. All, 1 day, 12 h and 3 h buttons pick a range, and a button longer than the log is hidden. The page is drawn with [Chart.js](https://www.chartjs.org) 4.5.1, [chartjs-plugin-zoom](https://www.chartjs.org/chartjs-plugin-zoom/) 2.2.0 and [Hammer.js](https://hammerjs.github.io) 2.0.8 (all MIT licence), which are built into the firmware. The samples are also available as JSON at `/graph.json`.
- The default timezone is now Finnish time (`EET-2EEST,M3.5.0/3,M10.5.0/4`) instead of UK time. A device that never changed `tz` switches to Finnish time on update; one with its own `tz` keeps it.
- The heating controller's full-power defaults are slower: `cold.hold` is 60 minutes (was 15) and `cold.rate` is 1800 s (was 600).
- Replaced Faikout auto with a new heating controller. [Manuals/Heating.md](Manuals/Heating.md) explains how to use it, and [docs/heat-control.md](docs/heat-control.md) has the design.
  - It runs only in heat mode, while `auto.e` is on and a target (`auto.t`) is set. `auto.e` is now off by default.
  - It sends the unit a fixed setpoint and limits demand to hold the room at the target. It uses the room temperature from a BLE sensor or MQTT.
  - When the room is warm, it turns heating off with a low setpoint.
  - Below −15 °C outside, it runs at demand 100% and controls the room with the setpoint.
  - It keeps its outputs as they are during a defrost. After several defrosts in a row, it turns heating off for a while.
  - If the room reading stops for 30 minutes, the unit's own thermostat takes over at the target.
  - It never turns the unit on or off, and leaves cool, dry and fan mode alone.
  - When it stops for any reason (switched off, unit off or out of heat mode), it sets demand back to 100%, quiet outdoor off, and the setpoint to `stop.temp` (default 22 °C). A setpoint someone set at the same moment is kept.
- New settings: `auto.curve` (target offset by outdoor temperature), `auto.stale`, `auto.smooth`, `stop.temp`, `demand.set`, `demand.table`, `demand.full`, `demand.start`, `demand.rate`, `demand.minrun`, `demand.fan`, `pid.kp`, `pid.ti`, `idle.temp`, `idle.over`, `idle.under`, `idle.min`, `idle.fan`, `cold.enter`, `cold.exit`, `cold.hold`, `cold.set`, `cold.rate`, `cold.kp`, `cold.ti`, `cold.fan` and `defrost.enter`, `defrost.exit`, `defrost.max`, `defrost.hold`, `defrost.loops`, `defrost.window`, `defrost.rest`.
- Removed support for the Faikout BLE remote. BLE is now only for room temperature sensors. A remote is ignored: it no longer changes the unit's power, mode, setpoint or fan, and Säädin no longer advertises its own state over BLE for a remote to show.
- Removed from Faikout auto: timed on/off, auto power on/off by temperature, heat/cool switching, auto fan, and the target range of the MQTT `control` command (its `env` still sets the room temperature). Removed settings: `auto.0`, `auto.1`, `auto.r`, `auto.p`, `auto.ptemp`, `auto.fmax`, `auto.lcontrol`, `lockmode`, `thermostat`, `thermref`, `temp.track`, `temp.adjust`, `temp.noflap`, `heat.over`, `heat.back`, `cool.over`, `cool.back`, `switchtemp`, `pushtemp`, `t.predicts`, `t.predictt`, `t.sample`, `t.coolmin`, `t.heatmax`, `no.fanauto`.
- Frost protection (`frosttemp`) still turns the unit on in heat mode, but no longer changes its setpoint.
- The web page's auto section is now an on switch, a target slider and a status line, for example "Demand 60% QO · target 21.3 (curve +0.30) · heat 350 W". Manual temperature, demand and quiet outdoor are greyed out while the controller runs. The settings page has the target curve, demand table and fan per state.
- The status JSON has `ctl`, `ctl_sub`, `ctl_target`, `ctl_curve`, `ctl_heatw` and `ctl_i`, and every change of state is sent as `info/<host>/heatctl` with the reason.
- Home Assistant gets a "Control state" sensor, sensors for heat wanted, the integral and the effective target, and number entities for the target, `pid.kp` and `pid.ti`. The climate's target sets `auto.t` while the controller is on and the unit heats. Its mode no longer shows `heat_cool` while controlling. `hvac_action` is now reported by default (`no.hvacaction` is off), showing defrosting, idle or heating.
- When a BLE room sensor stops reporting, its reading is dropped after 5 minutes instead of being kept.
- The MQTT `temp` command sets `auto.t` while the controller is on and the unit is in heat mode, like the Home Assistant climate target.
- `no.faikoutauto` (*Hide heating control*) now hides the heating controller from Home Assistant, and from the web page unless the controller is on and no settings password is set.
- Fixed a small memory leak when a `control` command has a field that fails.
- Firmware uploaded from the browser now starts on probation. Every page shows a banner with **Keep** and **Roll back now** buttons and a 10-minute countdown. Restarting from the web UI also keeps the firmware. If nobody keeps it in time, if it gets no IP address within 3 minutes, or if the device restarts any other way first (crash, power loss, MQTT `restart`), the device goes back to the previous firmware. The old firmware then says why the update was rolled back, until its next restart, and sends `info/upgrade` over MQTT. While new firmware is on probation, another upload is refused. This needs the new bootloader, flashed over USB once.
- The "Firmware" tab can boot the previous firmware, which then goes through the same probation.
- Faikout, or any other firmware that can't confirm itself, is installed without probation, so the bootloader doesn't switch it back on its next reset.
- Renamed the app from `Faikout` to `Saadin`. Binaries are `Saadin-<board>.bin`, the setup access point is `Saadin-…`, the Home Assistant device model is `Saadin`, and the app-wide MQTT topics use `Saadin` (for example `command/Saadin` for all devices). Settings are kept.
- The "Firmware" upload also accepts upstream Faikout images, so a device can go back to Faikout without USB.
- Reformatted all C code to ESP-IDF style. Only whitespace changed.
- Added clang-format and whitespace checks, run with prek.

## 2026-10-04

- Fixed a memory leak on every view of the settings page that shows a drop-down (enum) setting, such as the fan type.
- Fixed heap corruption when the Library settings page shows a stored certificate or key.
- Fixed a crash when the settings page or main page lists BLE sensors while the device drops a stale sensor from its list.
- Fixed a deadlock that could hang the web server and the main loop while a BLE Faikout remote changes the aircon and a browser has the main page open.
- Fixed the legacy `/aircon/set_control_info` API. A request that set the mode got no reply, leaked memory, and ignored the other values in the request (such as temperature and fan).
- Fixed the web server locking up for good (connection reset, while the aircon keeps working) when several WebSocket connections close at once.
- Builds are no longer signed, and the firmware no longer requires signed OTA images.
- Removed OTA downloads. The firmware no longer checks for or fetches updates from a server, and the `upgrade` command, the upgrade button and the `ota.*` settings are gone.
- Added firmware upload from the browser: the "Firmware" tab on the settings page (`/revk-ota`).

## 2026-10-03

- Forked from upstream Faikout.
- Removed the PCB designs, case models and product photos, which are still available upstream.
- Removed the release binaries and the A&A Declaration of Conformity.
- Removed the Makefile targets that published releases to the upstream OTA server.
- Removed these files from the git history as well.
- Rewrote the README.
