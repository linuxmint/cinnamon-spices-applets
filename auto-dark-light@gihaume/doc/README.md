# Design

<!-- TOC -->

- [1. Goals](#1-goals)
- [2. Modeling](#2-modeling)
    - [2.1. Daylight tracking](#21-daylight-tracking)
    - [2.2. Daylight computing](#22-daylight-computing)
- [3. Implementation](#3-implementation)
- [4. System interfaces](#4-system-interfaces)

<!-- /TOC -->

## 1. Goals

- Run indefinitely as a background service, reacting in real time, without ever working needlessly.
- Stay consistent: no sequence of events may lead to a stale or contradictory state.
- Make the automatic mode provide the most with minimal configuration.

## 2. Modeling

The diagrams in this section depict dataflow graphs using the following notation:

- Cylinders are data: values that procedures can read and produce.
- Rectangles are procedures, run either on an event or when their input data changes.
- Stadiums are triggers: events that carry no value.
- Half-rounded rectangles are delays: procedures run when the time they receive comes.
- Solid arrows are data flows, at all times.
- Dotted arrows are event flows, at given instants.

```mermaid
flowchart LR
    data[(data)] --> procedure[procedure]
    trigger([trigger]) -.-> procedure
    procedure ~~~~ time
    time[(time)] --> delay@{ shape: delay, label: "delay" }
    delay -.-> delay_trigger([trigger])
```

### 2.1. Daylight tracking

As astronomical modeling reliably predicts the sun's position from a `location` and a `time`, the `daylight` can be obtained by self-contained computation.

```mermaid
flowchart LR
    location[(location)] --> compute
    time[(time)] --> compute
    compute --> daylight[(daylight)]
```

The problem looks this simple, but naively polling the `daylight` would face the classic trade-off between latency and overhead, with no universally right interval to pick.

Since the `daylight` is a step function of `time`, changing only at twilights, a computation that also provides the `next twilight` only needs to be repeated then.

Using a delay, the computation can then set its own pace: the `next twilight` schedules a `tick`, which triggers an `update` of the `time`.

```mermaid
flowchart LR
    location[(location)] --> compute
    start([start]) -.-> tick
    tick([tick]) -.-> update[update]
    update --> time[(time)]
    time --> compute
    compute --> next_twilight[(next twilight)]
    next_twilight --> delay@{ shape: delay, label: "(delay)" }
    delay -.-> tick
    compute --> daylight[(daylight)]
```

### 2.2. Daylight computing

Daylight computing currently relies on `suncalc`, an analytical model that provides the `sunrise` and `sunset` of a given day.

With a wrapper searching for the strictly upcoming ones, the `daylight` is night when `sunrise` is before `sunset`, and day otherwise, while the `next twilight` is the earlier of the two.

```mermaid
flowchart LR
    location[(location)] --> compute_twilights[compute]
    time[(time)] --> compute_twilights
    compute_twilights --> sunrise[(sunrise)]
    compute_twilights --> sunset[(sunset)]
    sunrise --> is_before["#lt;"]
    sunset --> is_before
    sunrise --> min[min]
    sunset --> min
    is_before --> night[(daylight)]
    min --> next_twilight[(next twilight)]
```

The operating system's `time zone` setting makes a readily available, decent source for the `location`, which a database lookup can provide since time zones form a finite list.

Manual overrides can be introduced for the `location`, `sunrise` and `sunset`: when set, a manual value replaces the automatic one.

```mermaid
flowchart LR
    timezone[(time zone)] --> find_location
    manual_location[(manual location)] --> override_location
    manual_sunrise[(manual sunrise)] --> override_sunrise
    time[(time)] --> compute_twilights
    manual_sunset[(manual sunset)] --> override_sunset
    find_location[find] --> auto_location[(auto location)]
    auto_location --> override_location[override?]
    override_location --> location[(location)]
    location --> compute_twilights[compute]
    compute_twilights --> auto_sunrise[(auto sunrise)]
    compute_twilights --> auto_sunset[(auto sunset)]
    auto_sunrise --> override_sunrise[override?]
    auto_sunset --> override_sunset[override?]
    override_sunrise --> sunrise[(sunrise)]
    override_sunset --> sunset[(sunset)]
    sunrise --> is_before["#lt;"]
    sunset --> is_before
    sunrise --> min[min]
    sunset --> min
    is_before --> night[(daylight)]
    min --> next_twilight[(next twilight)]
```

All these procedures are pure, deterministic functions of their inputs, so daylight computing is safe from side effects and structurally reliable, fitting in a core layer.

## 3. Implementation

Modeling the problem is a solid guide for any implementation, but [MobX](https://mobx.js.org), a reactive state management library, lets the code be written straight in the model's own declarative language, with nodes wired as drawn.

With only imperative code, either each node calls the ones depending on it, burying the propagation in nested calls, or one big update function recomputes everything blindly, leaving each optimization an arbitrary choice, always open to question. Here, each node only states what it reads, so a change reaches exactly what depends on it, and nodes can stay single-purpose and simple.

MobX holds the declared dependency graphs, and fully handles and guarantees their end-to-end consistency. It also diffs values, caches computed ones, and lets updates be batched, so whether to optimize any part of the propagation is no longer a question.

## 4. System interfaces

The applet interacts with the system through the following interfaces:

| Provider  | Interface                         | Access ↓            | Specific use                                          |
| --------- | --------------------------------- | ------------------- | ----------------------------------------------------- |
| GSettings | `org.x.apps.portal`               | listen, write, read | themes presets                                        |
| GSettings | `org.cinnamon.desktop.interface`  | listen, write, read | themes presets                                        |
| GSettings | `org.cinnamon.theme`              | listen, write, read | themes presets                                        |
| GSettings | `org.cinnamon.desktop.background` | listen, write, read | backgrounds presets                                   |
| Cinnamon  | `AppletSettings`                  | listen, write, read | user settings, presets storage                        |
| Cinnamon  | `IconApplet`                      | listen, write       | state display, appearance and mode switching on click |
| Cinnamon  | `messageTray`                     | listen, write       | notifications with buttons                            |
| Cinnamon  | `ScreenSaverProxy`                | listen, read        | waiting for session unlock (before Cinnamon 6.8)      |
| D-Bus     | `org.freedesktop.timedate1`       | listen              | time zone changes                                     |
| Cinnamon  | `CinnamonDesktop.WallClock`       | listen              | time jump detection                                   |
| GLib      | `timeout_add_seconds`             | listen              | time update scheduling                                |
| Cinnamon  | `keybindingManager`               | listen              | user shortcut for appearance switching                |
| Cinnamon  | `global.log*`                     | write               | notification mirroring, error stacks                  |
| GLib      | `get_real_time`                   | read                | time updates                                          |
| GLib      | `TimeZone`                        | read                | location lookup, local time conversions               |
| GLib      | `get_os_info`                     | read                | GitHub issue report                                   |
| Cinnamon  | `config.PACKAGE_VERSION`          | read                | version-dependent behavior, GitHub issue report       |
| Gio       | `Subprocess`                      | run                 | user commands                                         |
| GNU       | `timeout`                         | run                 | time limit for user commands                          |
| Cinnamon  | `Util.spawn`                      | launch              | buttons opening system programs                       |
| Cinnamon  | `cinnamon-settings`               | launch              | calendar, themes, backgrounds                         |
| Gio       | `AppInfo`                         | launch              | GitHub issue report                                   |
