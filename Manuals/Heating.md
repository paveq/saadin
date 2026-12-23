# Heating control

Säädin has its own heating controller. It replaces *Faikout auto*. It keeps a room at a target temperature by limiting the heat pump's power ("demand"), so the unit runs steadily at low power instead of switching on and off.

The controller only works in heat mode. It never turns the unit on or off, and does nothing in cool, dry, fan or auto mode.

The design, with the reasons behind each choice, is in [docs/heat-control.md](../docs/heat-control.md).

## What you need

- **A room temperature reading.** Use a BLE sensor (see [BLE sensors](BLE.md)) or send the temperature over MQTT (see [Room temperature over MQTT](#room-temperature-over-mqtt)). The controller does not use the unit's own temperature sensor, because the unit reads too high when it heats hard.
- **A unit that supports demand control.** If the main web page has a *Demand* control, the unit supports it. Without demand control, the controller can only start and stop heating with the setpoint, so the room temperature swings more.
- **The liquid temperature** (`liquid` in the status), to detect defrosts. Without it, defrosts are not detected.
- **The outdoor temperature** (`outside` in the status), for the target curve and for target control. Without it, the target has no curve offset and target control never starts.

## Turning it on

1. Turn the unit on in heat mode.
2. On the web page, set **Target** to the room temperature you want, and turn on **Heating control**.

You can also use MQTT, for example `setting/GuestAC {"autoe":true,"autot":21.5}`, or the Home Assistant "Heating control" switch and "Heating target" number.

`auto.e` is off by default. The controller runs only when `auto.e` is on, `auto.t` is set, and the unit is on in heat mode.

While the controller runs, the web page greys out *Set*, *Demand* and *Quiet outdoor*. A status line under the target shows what the controller is doing.

## What it does

The controller is always in one of these states. The web status line and the `ctl` status field show the current one.

|State|Web status line|What the unit gets|When|
|-----|---------------|------------------|----|
|`off`|*(empty, or "Not running")*|Nothing|`auto.e` off, `auto.t` not set, unit off, or not in heat mode|
|`demand`|Demand 60% QO · target 21.3 · heat 350 W|Setpoint 30 °C, demand limited|Normal heating|
|`idle`|Heating off · target 21.3|Setpoint 16 °C, lowest demand|The room is more than 0.5 °C above the target|
|`cold`|Target control · setpoint 22.0 · target 21.3|Demand 100%, the setpoint adjusted|Below +2 °C outside|
|`nosensor`|No room reading · unit thermostat at 21.0|Setpoint = target, demand 100%|No room reading for 30 minutes|

QO is *quiet outdoor*. The controller turns it on at every demand level except plain 100%.

### Demand

The controller sends the unit a high setpoint (`demand.set`, 30 °C), so the unit always wants to heat. It then limits the unit's power with demand. A PI loop (proportional plus integral) works out how much heat the room needs, in watts of heat. That is the heat request. The controller keeps count of the heat request and the heat the unit gave (see [Heat output and COP](#heat-output-and-cop)); the difference so far is the heat deficit. It steps demand between the levels around the heat request so that the deficit stays near nothing. The levels are far apart at the top (95%, 100% with quiet outdoor and plain 100% give about 2200, 3900 and 6800 W of heat), so there demand moves between two of them, for 10 minutes or more at a time. Heat lost to a defrost is made up over the next two hours or so: it is added to the heat request to give the heat target, which is what the unit is to give.

So in this state the web page shows *Set* 30 °C. This is expected.

Demand changes at most once every 10 minutes (`demand.rate`), but one change can skip several levels.

### Heating off (idle)

When the room is more than `idle.over` (0.5 °C) above the target, demand is already at its lowest level, and heating has run for at least `demand.minrun` (30 minutes), the controller sets the setpoint to `idle.temp` (16 °C). The unit stops heating. At a higher demand level a room that is too warm only brings demand down, so heating goes off when even the lowest level is too much, not on a short overshoot in cold weather.

Heating starts again when the room falls below the target, after at least `idle.min` (30 minutes) off. Demand control carries on with the integral it had when heating went off, at the demand level which that calls for. Heat from elsewhere (an oven, a sauna, guests) can turn heating off for a while; once it is gone the house needs the heat it needed before.

### Target control

When it stays below `cold.enter` (+2 °C) outside for `cold.hold` (60 minutes), the controller stops limiting demand and lets the unit's own thermostat run it. Around freezing, where the unit defrosts often, this copes with defrosts better than demand control. The unit holds its own air intake at about the setpoint plus 2.5 °C, which leaves the room near the setpoint plus 0.5–1 °C, varying with the weather and the time of day. The controller steers the room to the target by moving the setpoint:

- It averages the room over `cold.avg` (3 hours), so a single defrost barely moves the average.
- A PI loop works out the setpoint the room needs: `cold.kp` (2) °C of setpoint for each °C the average is under the target, plus an integral that adds up how far the room itself is under the target, over hours (`cold.ti`, 9 hours). A house answers a setpoint change only in small part at once and mostly over many hours, so the integral is slow, and what stays of the setpoint change is in the integral, not in the error.
- The setpoint follows the setpoint asked for in steps of 0.5 °C: one step once it is more than 0.35 °C away, and at least `cold.dwell` (1 hour) between steps, also after entering target control. It is one step at a time however far away the setpoint asked for is, as big setpoint jumps are reported to bring on defrost loops.
- The setpoint stays within `cold.min`…`cold.max`. While it is held at one of them, the integral does not add up any further that way, so the setpoint comes off the limit as soon as the room turns.
- With `cold.ff` set, the setpoint also follows the weather. A colder day needs a higher setpoint, and the room shows that only hours later, so without it the room runs a few tenths of a degree warm for half a day when the weather turns mild, and cool when it turns cold. `cold.ff` is how many °C the setpoint asked for rises for each °C it gets colder outside, taken from the outdoor temperature averaged over `cold.ffavg` (3 hours). It is off (0) by default. To find a value, look at *Integral by outdoor temperature* on the graph page after a spell with both mild and cold days: the slope of the line through the dots, which the chart names, shows which way to go: above `cold.ff`, raise it; below, lower it. With `cold.ff` at 0 the slope reads lower than what the house asks for, as the integral was running behind the weather. 0.15 is a fair first try. In steady weather it changes nothing.

Quiet outdoor stays on down to `cold.quiet` (−5 °C) outside. The outdoor unit then runs gentler, and builds up frost more slowly, so it defrosts less often. Below that it is off, so the unit can give all it has. It comes back on once it is 0.5 °C above `cold.quiet` again. To run target control with quiet outdoor always off, set `cold.quiet` to `cold.exit` or above.

It starts at `cold.set` (23 °C). If it is already below `cold.enter` when heating control starts, it goes straight to target control, without the 60 minutes.

It goes back to demand control when it stays above `cold.exit` (+5 °C) for 60 minutes.

### Defrosts

When the liquid temperature drops below `defrost.enter` (5 °C), the controller treats it as a defrost. It keeps its outputs as they are until the liquid temperature is back to `defrost.exit` (25 °C), or for at most `defrost.max` (30 minutes). The web status line shows "❄ defrost".

For `defrost.hold` (10 minutes) after a defrost, demand stays at `defrost.holdmax` or below and does not go up, so the unit settles after the defrost. The default 100% means 100% with quiet outdoor: plain 100% is never used in the hold, because without a limit the unit surges to full power after a defrost. Set 95% to hold it down further. In target control the setpoint does not go up either, and the room average and the integral keep running; a step is never taken during the defrost itself. The integral keeps running, so it learns the heat the defrost cost, and demand can step up when the hold ends. The status line shows "after defrost". If a fan speed is set for the state, it is sent again, because the unit does not restore it after a defrost.

With `defrost.watchdog` on (it is off by default), if there are more than `defrost.loops` (3) defrosts within `defrost.window` (90 minutes), the controller turns heating off for `defrost.rest` (15 minutes). The fan is on auto for that time, whatever `idle.fan` is, and the fan for the state is set again when heating resumes. Demand control carries on with the integral it had. The status line shows "rest after defrost loop". This stops the unit from defrosting over and over.

### No room reading

A BLE reading counts as lost after 5 minutes without an update. An MQTT reading counts as lost after `t.control` (600 seconds).

While the reading is lost, the controller keeps its outputs as they are. After `auto.stale` (30 minutes) it hands over to the unit's own thermostat: setpoint = target, demand 100%, quiet outdoor off. When a reading comes back, it starts again in demand control.

### When it stops

When the controller stops for any reason (`auto.e` off, unit off, or the mode changes from heat), it sets demand to 100%, quiet outdoor off, and the setpoint to `stop.temp` (22 °C). If someone changed the setpoint at the same moment, that setpoint is kept.

### Changes from elsewhere

If the IR remote, Onecta or anything else changes the demand, setpoint, quiet outdoor or fan, the controller sets them back within a minute. Econo is kept off, because econo and demand use the same unit setting. To change these by hand, turn the controller off first.

The Home Assistant climate target and the MQTT `temp` command set `auto.t` while the controller is on and the unit is in heat mode. In other modes they set the unit's setpoint as before. The web *Target* always sets `auto.t`.

### After a restart

The controller keeps what it has learnt over a restart of the device, so the room does not cool while it learns it all again. When heating starts for the first time after the restart, it carries on where it was:

- In demand control, at the same demand level, with the same integral, the same heat per watt learnt from the heat output, and the same heat deficit, including heat a defrost cost that is still to be made up.
- In target control, at the same setpoint and room average, and it stays in target control. The next setpoint step is `cold.dwell` after the restart at the soonest.
- With heating off, it stays off. Heating starts again after `idle.min` (30 minutes) at the earliest, counted from the restart, with the integral it had when heating went off.
- In the rest after a defrost loop, the rest starts again and lasts `defrost.rest` (15 minutes).

Minimum times and holds start again, as if the controller had just changed to that state. A defrost in progress at the restart is not remembered.

The log and the `info/<host>/heatctl` MQTT message show a resume as the reason for the change, for example `OFF -> DEMAND (resumed after restart, demand 70 QO, integral 1450 W)`. The status line on the web page says "resumed after restart" for 10 minutes.

The controller starts afresh, in demand control at `demand.start` (60%), when:

- The power was cut, or something else powered the chip down, such as the reset button. Flashing firmware over USB may count as this too, depending on how the board is reset afterwards; an upgrade over the network does not.
- The restart was more than 30 minutes ago by the time the unit is on in heat mode again.
- Heating control was switched off, or the unit was off or not in heat mode, before the restart. It also does not resume when heating control is switched off just after the restart.
- The controller had no room reading (the unit's own thermostat was in charge).
- New firmware keeps it somewhere else or in another form, or a setting has changed so that it no longer fits, for example a demand table without the demand level in use. The reason in the log then says why, for example `start, not resumed: level not in demand.table`.

Nothing is written to flash for this.

## Settings

Set these on the *Advanced* settings page, or over MQTT. While the controller is on, the main settings page also has the target curve, the demand table and the fan settings. In MQTT JSON, leave out the dot: `auto.t` is `autot`, for example `setting/GuestAC {"pidkp":250}`. All settings in these tables take effect at once, except `t.control`: changing it restarts the device.

### Main

|Setting|Default|Meaning|
|-------|-------|-------|
|`auto.e`|off|Heating control on|
|`auto.t`|not set|Target room temperature, °C|
|`auto.curve`|empty|Target offset by outdoor temperature, see [Target curve](#target-curve)|
|`auto.curveon`|on|The target curve is in use. Off keeps `auto.curve` and uses no offset|
|`fan.flow`|see [Heat output and COP](#heat-output-and-cop)|Air flow by indoor fan speed, for the heat output estimate on the graph|
|`auto.b`|empty|BLE sensor to use for the room temperature|
|`auto.stale`|1800 s|No room reading for this long hands over to the unit's thermostat|
|`auto.smooth`|0 s|Room temperature smoothing. 0 for none. Try 300 s if your sensor reports in 0.1 °C steps and the heat request jumps with each flicker|
|`stop.temp`|22 °C|Setpoint left on the unit when the controller stops|
|`t.control`|600 s|An MQTT room reading counts as lost after this long|

### Demand control

|Setting|Default|Meaning|
|-------|-------|-------|
|`demand.set`|30 °C|Setpoint sent to the unit. Many units cap the heat setpoint at 30 °C, so a higher value is resent every minute
|`demand.table`|see below|Demand levels and their watts|
|`demand.cop`|3.0|Heat per watt of the demand table, roughly. The controller learns the real figure from the heat output estimate; this is where it starts, and all it has without the estimate (`fan.flow` blank)|
|`demand.full`|on|Allow plain 100% (quiet outdoor off). Off: the highest level is 100% with quiet outdoor|
|`demand.start`|60%|Demand level to start at|
|`demand.rate`|600 s|Minimum time between demand changes|
|`demand.minrun`|30 min|Minimum heating time before heating off|
|`demand.fan`|Leave|Fan speed: `Leave`, `Auto`, `1`–`5` or `Quiet`|
|`pid.kp`|900 W/°C|Extra heat (watts of heat) per degree below the target|
|`pid.ti`|90 min|Integral time. Shorter corrects a steady error faster. 0 turns the integral off: it stays where it is, so the heat request is that plus `pid.kp` times the error (P only)|

### Heating off

|Setting|Default|Meaning|
|-------|-------|-------|
|`idle.temp`|16 °C|Setpoint while heating is off|
|`idle.over`|0.5 °C|Heating off when the room is this much above the target|
|`idle.under`|0 °C|Heating on again when the room is this much below the target|
|`idle.min`|30 min|Minimum time heating off|
|`idle.fan`|Leave|Fan speed while heating is off|

### Target control

|Setting|Default|Meaning|
|-------|-------|-------|
|`cold.enter`|+2 °C|Target control below this outdoor temperature|
|`cold.exit`|+5 °C|Back to demand control above this outdoor temperature|
|`cold.hold`|60 min|The outdoor temperature must stay past `cold.enter` or `cold.exit` this long|
|`cold.set`|23 °C|Setpoint on entering target control. Set it near what the room needs: the room runs about 0.5–1 °C over the setpoint|
|`cold.avg`|180 min|The room is averaged over this long for the proportional part. 0 takes the room as it is|
|`cold.kp`|2|Setpoint change (°C) per °C the average room is below the target|
|`cold.ti`|540 min|Integral time. 0 for no integral (P only)|
|`cold.ff`|0|Setpoint change (°C) per °C the outdoor temperature falls, on its average over `cold.ffavg`. 0 for none|
|`cold.ffavg`|180 min|The outdoor temperature is averaged over this long for `cold.ff`. Shorter follows the weather sooner. 0 takes it as the controller has it, which is averaged over half an hour|
|`cold.dwell`|60 min|Minimum time between 0.5 °C setpoint steps, and from entering target control to the first|
|`cold.quiet`|−5 °C|Quiet outdoor on down to this outdoor temperature, off below it|
|`cold.fan`|Leave|Fan speed in target control. Outdoor sets it by outdoor temperature from `cold.fanmap`|

The defaults of the setpoint loop have not run on a real unit yet.

### Defrost

|Setting|Default|Meaning|
|-------|-------|-------|
|`defrost.enter`|5 °C|A defrost starts when the liquid temperature drops below this|
|`defrost.exit`|25 °C|The defrost is over when the liquid temperature is back to this|
|`defrost.max`|30 min|The defrost is over after this long anyway|
|`defrost.hold`|10 min|After a defrost, demand does not go up for this long. 0 for no hold|
|`defrost.holdmax`|100%|Highest demand in the hold. 100 is 100% with quiet outdoor; plain 100% is never used in the hold|
|`defrost.watchdog`|off|Turn heating off for a while after a defrost loop (more defrosts than `defrost.loops` within `defrost.window`)|
|`defrost.loops`|3|More defrosts than this…|
|`defrost.window`|90 min|…within this long…|
|`defrost.rest`|15 min|…turn heating off for this long|

A liquid temperature drop counts as a defrost only after the coil has been hot (at `defrost.exit`) since heating started. So a coil that cooled down while heating was off is not taken for a defrost.

### Demand table

`demand.table` lists the demand levels the controller may use, as `demand:watts`, lowest first. `100q` is 100% with quiet outdoor. The default is:

```
40:270,50:340,60:400,70:465,75:500,80:530,85:570,90:605,95:640,100q:1510,100:2470
```

The watts are the power one unit drew at each level. Up to 95% they follow about 6.7 W per %: 50, 60 and 70% were measured at −1…−2 °C outside, and the other levels lie on the same line. The 75% and 90% levels make the steps more even, about 30–65 W each. The unit draws more at the same level in colder weather. The controller multiplies the watts by the heat the unit gives per watt (it starts from `demand.cop` and learns the rest from the heat output estimate) to know about how much heat each level gives. It goes by the heat the unit really gave, so the order of the levels and their spacing matter more than the exact watts. An invalid table is reported on `error/GuestAC/heatctl` and the default is used instead.

### Target curve

`auto.curve` raises or lowers the target with the outdoor temperature. It is a list of `outdoor:offset` points, for example `-25:1.0,-10:0.5,0:0`: 1 °C warmer at −25 °C outside, 0.5 °C at −10 °C, and no change at 0 °C and above. Between points the offset is interpolated linearly. Beyond the ends it stays at the end value. The outdoor temperature is smoothed over 30 minutes.

`auto.curveon` switches the curve off and on without losing its points: it is *Target curve* on the main settings page, and the points are *Target curve points* below it while it is on. Off, the target is `auto.t` as it is.

The web status line shows the curve offset to 0.01 °C, for example "target 21.3 (curve +0.30)". It is left out when the offset is 0. An invalid curve is reported on `error/GuestAC/heatctl` and no offset is used.

## Tuning

Start with the defaults and watch the room for a day or two.

- The room stays below the target for hours: raise `pid.kp`, or shorten `pid.ti`.
- The room swings slowly above and below the target: lower `pid.kp`, or lengthen `pid.ti`.
- Heating stops and starts too often: raise `idle.over` or `idle.under`, for example to 0.8 and 0.3.

Known problem: in a room that heats up and cools down slowly, where the heat needed is just below the `100q` level, the controller can swing between demand control and heating off over about 12 hours.

## Room temperature over MQTT

Without a BLE sensor, send the room temperature in a `control` command at least every `t.control` seconds:

```
command/GuestAC/control {"env":21.3}
```

Or set `auto.topic` to a topic to follow and `auto.payload` to the JSON field in its payload that holds the temperature.

## Watching it

- **Status:** the status JSON (`state/GuestAC/status`) has `ctl` (state), `ctl_sub` (`defrost`, `hold` or `rest`), `ctl_target` (target with the curve offset), `ctl_curve` (the curve offset), `ctl_heatw` (heat request, W) and `ctl_i` (the integral). `ctl_i` is in watts, except in target control, where it is the room average in °C.
- **MQTT:** each change of state is sent to `info/GuestAC/heatctl`, with the reason and the inputs.
- **Home Assistant:** a "Control state" sensor, "Heat request", "Heating integral" and "Effective target" sensors, and numbers for "Heating target", "Heating gain" (`pid.kp`) and "Heating integral time" (`pid.ti`). `hvac_action` shows heating, idle or defrosting.
- **Graph:** the *Heating graph* link at the bottom of the main page, above *Settings*, opens `/graph`. It shows the log the device keeps, some weeks of it, as strips stacked on one time axis, in six groups. Each strip has one scale, so a defrost lines up down the page.
  - **Room:** the room temperature as the controller sees it (after `auto.smooth`), the target and, where the curve has moved it away from the target somewhere in the log, the effective target, with the outdoor temperature in a strip below. In target control it also shows the average room. The outdoor temperature drawn is the one the controller acts on: the unit's reading averaged over half an hour, and held through a defrost and the hold after it, when the reading jumps by a few degrees.
  - **Setpoint wanted and given**, only for target control. The first strip has the setpoint the PI loop asks for (before the 0.5 °C steps) and the setpoint the unit was given, stepping after it. The strip below, *Setpoint parts*, has what the setpoint asked for is made of, as three lines on one scale: the proportional part, `cold.kp` times the effective target less the average room, and the integral in two parts, *Integral from the room*, which is what the room error has made of it, and with `cold.ff` set *Feed-forward*, which is what the outdoor temperature has moved it by. The integral's two parts have no zero of their own, so each is drawn as its change since the left edge of the range shown, and both start from 0 there; they move as the range does. The setpoint asked for is the proportional part plus the integral, so over the range shown it has moved by what the three lines have. In steady weather the feed-forward line is level. The line of the integral from the room stays level through a change of weather when `cold.ff` is right; when it moves the same way as the feed-forward line, `cold.ff` is too low, and when it moves the other way, too high. The outdoor temperature of the Room group is repeated in a strip right below, to read the two together. Another strip has the unit's own room reading less the setpoint: that is what the unit's own thermostat works on. A log saved by older firmware has no kp in target control, so it shows no integral or proportional part there.
  - **Heat wanted and given**, in watts of heat: the heat request and its integral (in demand control only), the heat target, the demand level, the estimated heat output and its mean over the last 2 hours. A log of target control alone has only the last two, and the group is named *Heat given*. The heat target is the heat request plus the making up for what the last defrosts cost. The demand level line is the heat the controller takes the level in use to give (its watts in `demand.table` times the heat per watt), so it shows demand stepping between the levels around the heat request. The mean heat output counts the defrosts in, so it should follow the heat request; if it stays above or below, the controller is not getting the heat it asks for. The proportional part is hidden until you click it. A strip below has the heat deficit (Wh): the heat target less the heat given so far, which demand steps up or down to bring back to nothing.
  - **Compressor side:** a band with the name of the demand level in use (`95`, `100q`, `100`), darker for more watts in `demand.table`; the power consumption, with the level's watts in `demand.table` as a line to check it against; and the compressor frequency (Hz). In target control, where there is no level, a band has quiet outdoor, on or off, when `cold.quiet` has changed it in the log loaded.
  - **Air side:** the unit's liquid temperature, its own room reading in a strip of its own, where a defrost does not flatten it, and the indoor fan speed (rpm) as the unit reports it. A band above them has the fan setting when it has changed in the log loaded, darker for faster. With the compressor side they show how the unit responds to each demand level and what a defrost looks like. The fan speed is the real one, so it shows when the unit slows the fan because the coil is cool, whatever fan setting is chosen.
  - **Efficiency:** the COP (heat output divided by power): each sample's, and the mean over the last 6 hours, which counts the defrosts in. The heat per watt of the demand table, which the controller learns from the heat output (it starts at `demand.cop`), is hidden until you click it. See [Heat output and COP](#heat-output-and-cop) for how far to trust them.
  - **The range shown, summed up:** figures and charts that follow the range shown. The figures are the electricity drawn and the heat given (kWh, the heat an estimate), the COP with the defrosts counted in, how many defrosts began and the share of the time they took, the mean outdoor temperature with its least and most, and the mean of the room less the effective target with its least and most. *Power at each demand level*, shown when the range has demand control in it, has the median power the unit drew at each level and the 10th to 90th percentile, next to the level's watts in `demand.table`. It counts steady running only: no defrost or hold, and from two minutes into a level. *COP by outdoor temperature* has one dot for each defrost cycle, from the start of one defrost to the start of the next, with the defrost counted in. *Time between defrosts by outdoor temperature* has the same cycles by how long each was, in minutes; one longer than three times the median, as when the weather needed no defrost for a while, is drawn at the top. *Room temperature through a defrost* lays the defrosts over each other, from 10 minutes before each to 45 minutes after, with the median as a heavy line and its lowest point named. When the range has target control in it: *Average room less target* has the share of the time the average room spent at each distance from the effective target, in bins of 0.1 °C (0.2 °F), defrosts left out, with the median marked; *Integral by outdoor temperature* has one dot for each hour of target control, the hour's mean integral against its mean outdoor temperature, which shows where the setpoint settles for the weather. Later hours are darker, and a thin line joins each hour to the next, so the integral running behind the weather shows as a loop. With 12 hours or more over 3 °C or more of weather it draws the line that fits them best and names its slope, in °C of setpoint per °C colder: a figure for `cold.ff`. The integral runs behind a change in the weather by whatever `cold.ff` does not give at once, so after a quick change the slope lies between `cold.ff` and what the house asks for: with `cold.ff` at 0 it reads low. A slope above `cold.ff` says raise it, and one below says lower it.

  Heating off, no room reading, defrosts, the hold after a defrost and the rest after a defrost loop are shaded in every strip. Target control is shaded on the strip of the whole log at the top only. A dashed line marks each change of kp or ti (`pid.kp`/`pid.ti` in demand control, `cold.kp`/`cold.ti` in target control), named on the strip of that control; going from one control to the other is no change. Move the pointer over a strip, or tap it: a line runs down every strip, every legend shows its value at that moment, and the line above the strips shows the time, the state, the demand level, the fan setting and the kp and ti in use. While the pointer is elsewhere they show the latest sample in the range. Click a legend entry to show or hide it.

  The strip at the top has the whole log: drag across it to choose the range shown, and drag the chosen range to move it. On the strips, drag to pan, ctrl+scroll or pinch to zoom, and double-click for the whole log. The *All* button shows the whole log, and *2 weeks*, *1 week*, *3 days*, *1 day*, *12 h* and *3 h* show the latest of that much. A range button is hidden while the log is shorter than it. Each strip's scale fits what is in the range shown.

  The device keeps one sample every 15 seconds in about 1.4 MB of PSRAM (never more than three quarters of the PSRAM the board has). The newest hour is held as it is, and each hour before it packed: every value as its change from the sample before, and a value that stays as it is in two bytes, three if it stays for more than half an hour. Packed, a sample takes 6 to 9 bytes in place of 48, so the log holds about 5 weeks of target control or 3 to 4 weeks of demand control, more the steadier the running, and what comes out is exactly what went in. When it is full the oldest hour makes way for the newest. Boards without PSRAM keep some 8 hours, packed 15 minutes at a time. The samples are lost when the device restarts. The page reads the log from `/graph.pb` (below). It loads the last 12 hours of the log at first, which is much quicker than all of it, and up to an hour more, as a reply starts at the start of the hour that holds the first sample asked for. *All*, or a longer range under *Show*, loads that much of the log, and the address keeps the choice (`/graph?span=all` for the whole log); a choice made while the page is still loading stops that load. Reload the page to update it, or choose an interval under *Refresh* and the page adds the new samples by itself; it is off unless you choose one. A refresh keeps the range shown, and moves it along if it reached the latest sample. Another interval can be given in the address, for example `/graph?refresh=120` for two minutes. The samples are also available as JSON at `/graph.json`, with the demand table in use as `table`. That gives the whole log; `/graph.json?span=3600` gives the last hour (in seconds), and `/graph.json?since=N` the samples from number N on, where `seq` in a reply is the number of its first sample, `begin` that of the oldest sample the device holds, and `boot` changes when the device restarts and the numbers start again. The reply is gzipped for a client that accepts it (`curl --compressed`), on boards with PSRAM. The same samples are at `/graph.pb` as protobuf, described in `ESP/main/heatlog.proto`: the packed hours as the device keeps them, oldest first, which takes the device far less work than `/graph.json`. It is gzipped in the same way and takes `span` and `since` too; it may start a little before the first sample asked for, at the start of the hour that holds it, and a client leaves out what it did not ask for. The heat-review skill's `pull.py` reads it. *Saved log* shows a log saved earlier in place of the device's log, until the page is reloaded: a `/graph.pb` reply (`curl --compressed -o log.pb http://<device>/graph.pb`), or the JSON of `/graph.json`, as the heat-review skill saves it; a file saved by older firmware has no `table`, so it shows no demand level.
- **Log:** each change of state with its reason, for example `heatctl: DEMAND -> IDLE (…)`, and a status line every 10 minutes.

`no.faikoutauto` (*Hide heating control*) hides the heating control from Home Assistant. It also hides it from the web page, unless the controller is on and no settings password is set.

## Heat output and COP

The unit does not measure the heat it gives out, so Säädin estimates it from the air that passes through the indoor unit:

heat output (W) = 0.335 × air flow (m³/h) × (liquid temperature − unit's room reading)

- The air flow comes from the indoor fan speed the unit reports, through `fan.flow`.
- The unit's own room reading is the temperature of the air it takes in.
- The liquid temperature is close to the temperature of the air it blows out (measured on Perfera units by forum users).

COP is the heat output divided by the power consumption the unit reports.

`fan.flow` is a list of up to 8 `rpm:m³/h` points, linear between points and flat beyond the ends. The estimate uses the fan speed the unit reports, not the fan setting, so a fan the unit has slowed for a cool coil, or any speed between two settings, gets the air flow between the nearest points. Set `fan.flow` blank for no estimate.

The default, `0:0,510:342,570:426,660:534,750:636,940:828,1120:1104,1400:1380`, is for a Perfera 40:

|Fan setting|Fan speed|Air flow|
|-------|-------|-------|
|Quiet|510 rpm|342 m³/h|
|1|570 rpm|426 m³/h|
|2|660 rpm|534 m³/h|
|3|750 rpm|636 m³/h|
|4|940 rpm|828 m³/h|
|5|1120 rpm|1104 m³/h|

The fan speeds were read from one unit at each setting. The air flows are from a forum post, taken here as quiet and fan 1 to 5. Below quiet the air flow falls in a line to nothing at a stopped fan, and the last point, 1400 rpm, carries the line on above fan 5.

Other models move a different amount of air at the same fan speed. To set it for your unit, set each fan speed in turn while heating, read the fan speed (rpm) at each from the graph, where the line above the strips shows the fan setting, and pair it with the air flow from the data sheet. Daikin's tables give 306, 360, 600 and 1020 m³/h in heating for silent, low, medium and high on a Perfera 40 (FTXTM40A and S), and 282, 336, 462 and 702 m³/h on a Perfera 30 (FTXTM30A).

Treat the numbers as rough. The air flow is not measured, the temperatures come in 0.5 °C steps, and the liquid temperature is not exactly the outlet air temperature. A change in COP from one demand level to another on the same unit means more than the value itself. During a defrost the fan stops, so the heat the defrost takes from the room is not counted; the 1 h mean still counts the power the defrost used.
