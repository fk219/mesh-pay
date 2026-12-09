# Brag Plan: MeshPay

## What is this app?
A simulated deferred UPI settlement system over a Bluetooth-style mesh: payments are encrypted on a sender, relayed by nearby phones while offline, and settled exactly once when a 4G bridge uploads them.

## The angle
The accounting is the product. Twenty copies of the same ciphertext can arrive at once — the durable claim and MongoDB transaction let exactly one settle and drop the other nineteen, with the ledger still balancing to zero.

## Hook (first 2-3 seconds)
"No signal." on near-black navy — then "Still pays." lands in signal lime beneath it. The contradiction earns the watch.

## Key moments (the middle)
- Mesh gossip: a packet dot hops relay phone → relay phone → bridge, then the bridge fires "SETTLE" at the API.
- Duplicate storm: twenty chip rows slam in — one flips lime "SETTLED", nineteen flip muted "DUPLICATE_DROPPED".
- Ledger: DEBIT −₹500 / CREDIT +₹500 rows land, then "RECONCILIATION Δ 0".

## Outro / punchline
"MeshPay." then "One delivery."

## User flow worth showing
Control room: seal payment → gossip rounds → bridge flush → settlement → ledger + reconciliation. Centerpiece is the duplicate storm.

## Voiceover script
1. "Payment packets over a mesh. Offline, encrypted, delayed." (~3.5s)
2. "The bridge uploads; the ledger settles." (~2.3s)
3. "Twenty copies arrive at once — exactly one settles, nineteen drop." (~4.2s)
4. "Double-entry, reconciled to zero." (~2.2s)
5. "MeshPay. One delivery." (~1.8s)

## Tone
- Preset: polished
- Creative direction: a calm systems film about money that never loses a rupee
- Interpretation: dark surfaces, mono data type, motion only where packets move; the storm is the one loud moment.

## Format: landscape — 1920×1080
## Duration: ~16.5s (flex to VO)

## Visual identity (from the project)
- Background: #080c10; surface #0d1419; line rgba(232,245,238,0.12)
- Accent: #b8f36b (signal lime) for SETTLED/alive states; coral-red #ff5147 reserved for drops
- Text: #eaf4ee; muted #8fa5a7
- Display font: Archivo Black (hook) / Space Mono (data)
- Body font: Inter
- Strongest visual element: the packet dot hopping the mesh; chip rows flipping to DUPLICATE_DROPPED

## Share copy (draft)
MeshPay: offline payments over a Bluetooth-style mesh, settled exactly once. Twenty duplicates arrive — one settles, nineteen drop, and the ledger still balances to zero.

## Audio direction
- Role: low techy bed under a calm, precise narration
- Music: happy-beats-business-moves-vol-9 (tight, minimal)
- Music treatment: volume ~0.13 constant (VO nearly always present), fade out last 1.5s
- Music cue guidance: detect at composition via `npx hyperframes beats`; lock the first DUPLICATE_DROPPED wave and the outro
- Audio-reactive treatment: none
- SFX posture: sparse; soft packet ticks per hop, one click on bridge flush, tick per chip wave
- Audio-coupled moments: packet hops (3 soft ticks), bridge flush (click), storm waves (2 ticks), Δ 0 landing
- Restraint rule: no drama; this is a systems film

## Captions (drops, bottom-left)
1. "Offline payments. Deferred settlement."
2. "Gossip → bridge → ledger."
3. "Exactly one settles."
4. "Δ 0 — always."
5. "One delivery."

## Storyboard

### Scene 1 — Hook — 3.4s
Near-black navy. "No signal." slams in (Archivo Black, ink white). Beat. "Still pays." lands beneath in signal lime. VO 1. Caption 1 at 0.7s.
Sequential/interaction: none
Audio intent: dry, confident
Audio-coupled idea: none
Music: minimal bed, low
Transition mood: hard → Scene 2

### Scene 2 — The mesh — 3.4s
Five phone nodes (circles, mono labels R1–R4, B) arranged in a loose ring. A lime packet dot travels relay → relay (three hops, three soft ticks), reaches the bridge node which pulses, and an "UPLOAD → SETTLE" line fires toward the API block. VO 2. Caption 2.
Sequential/interaction: yes — packet hops 3×, bridge pulse
Audio intent: quiet mechanics
Audio-coupled idea: tick per hop, click on flush
Music: continues
Transition mood: clean → Scene 3

### Scene 3 — Duplicate storm — 4.4s
"20 UPLOADS · ONE PAYMENT" kicker. Twenty chip rows slam in fast in two columns (cipher hash fragments). One row flips lime "SETTLED"; the rest flip muted "DUPLICATE_DROPPED" in three quick waves. VO 3. Caption 3.
Sequential/interaction: yes — 20 rows, wave flips
Audio intent: the one dense moment
Audio-coupled idea: two wave ticks
Music: swells slightly
Transition mood: hard → Scene 4

### Scene 4 — The ledger — 2.7s
Two ledger rows land: "DEBIT · alice@demo · −₹500" / "CREDIT · bob@demo · +₹500". Then "RECONCILIATION Δ 0" in lime. VO 4. Caption 4.
Sequential/interaction: yes — rows then readout
Audio intent: resolution
Audio-coupled idea: soft tick per row
Music: low
Transition mood: soft → Scene 5

### Scene 5 — Outro — 2.6s
"MeshPay." + "One delivery." beneath. VO 5. Caption 5. Music fades.
Sequential/interaction: none
Audio intent: resolution
Audio-coupled idea: low logo landing
Music: fades out

**Music mood for this video:** minimal, techy
**Audio summary:** precise narration over a quiet bed; the storm is the only dense beat.
