
## Amendments at fix pass (2026-12-21)

1. Partly decoded echoes: every text (`message`, `stack`, `name`, `code`, thrown strings) is first stripped of the raw secrets, then normalised (`+` as space, two tolerant percent-decoding rounds) and stripped again. The copy carries the normalised text only when that second pass removed a secret. `name` and string `code` are stripped like `message`.
2. Hostile thrown values: classification is wrapped, so a throw during it classifies as `unknown`. Every property read in the sanitiser is guarded. An unreadable `message` becomes `transport error (unreadable)` with a frameless stack.
3. A `JustUsError` thrown by the transport keeps its identity, but its `cause` is replaced by the sanitised chain. Mutating it is acceptable because it is our own class, built for this request. When `cause` is not configurable, a clone with the same prototype and own properties is thrown instead (class and code kept, identity not).
