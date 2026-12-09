# Hyperframes Composition Brief: MeshPay

## Objective
Create a short launch-style brag video for MeshPay with voiceover and captions.

## Output
- Composition directory: `E:\FKodeLabs\Portfolio Projects\MeshPay\brag-output\composition\`
- Rendered video: `E:\FKodeLabs\Portfolio Projects\MeshPay\brag-output\brag.mp4`
- Format: landscape — 1920×1080
- Duration: ~16.5s (flex to VO; never past 25s)

## Source Material
- Project root: `E:\FKodeLabs\Portfolio Projects\MeshPay`
- Primary files read: `README.md`, `docs/case-study.md`, `api/src/security.js`, `api/src/ledger.js`, `web/src/styles.css`
- Product name: MeshPay
- Tagline / strongest claim: "Offline payments, deferred settlement, one delivery." — "20 concurrent duplicate uploads → 1 SETTLED, 19 DUPLICATE_DROPPED"
- Key UI or visual moment to recreate: the duplicate storm (chip rows flipping to SETTLED/DUPLICATE_DROPPED) and the packet hop across the mesh
- Copy that must appear verbatim:
  - "No signal." / "Still pays."
  - "SETTLED" / "DUPLICATE_DROPPED"
  - "DEBIT · alice@demo · −₹500" / "CREDIT · bob@demo · +₹500"
  - "RECONCILIATION Δ 0"

## Creative Direction
- Tone preset: polished
- Creative direction: a calm systems film about money that never loses a rupee
- Interpretation: dark surfaces, mono data type; motion only where packets move
- Angle: the accounting is the product — exactly-once under a duplicate storm
- Hook: "No signal." → "Still pays."
- Outro / punchline: "MeshPay. One delivery."
- Avoid: generic SaaS language, abstract filler, invented claims

## Visual Identity
- Background: #080c10; surface #0d1419; hairline rgba(232,245,238,0.12)
- Text: #eaf4ee; muted #8fa5a7
- Accent: #b8f36b (signal lime); drop state #6b7d80 muted
- Display font: Archivo Black (hook) + Space Mono (data)
- Body font: Inter
- Visual references: the control room's chip rows, mono labels, lime signal color

## Storyboard
Scene summary (contract = brag-plan.md):
1. Hook — 3.4s — "No signal." / "Still pays."
2. The mesh — 3.4s — packet hops R→R→B, bridge pulses, "UPLOAD → SETTLE"
3. Duplicate storm — 4.4s — 20 rows; 1 SETTLED, 19 DUPLICATE_DROPPED in waves
4. The ledger — 2.7s — DEBIT/CREDIT rows; "RECONCILIATION Δ 0"
5. Outro — 2.6s — "MeshPay." / "One delivery."

## Audio
- Audio role: low techy bed under calm narration
- Audio arc: quiet → slight swell at storm → resolution → fade
- Music: `assets/music/happy-beats-business-moves-vol-9-by-ende-dot-app.mp3`
- Music treatment: volume ~0.13, fade out last 1.5s
- Music cue guidance: detect via `npx hyperframes beats`; lock the first DUPLICATE wave and the outro
- Audio-reactive treatment: none
- Audio-coupled moments:
  - Scene 2 — three packet-hop ticks; click on bridge flush
  - Scene 3 — two wave ticks
  - Scene 4 — soft tick per ledger row
  - Scene 5 — low logo landing
- SFX selection guidance: soft low ticks; one click; no shimmer
- SFX analysis guidance: brag skill `assets/sfx/sfx-analysis.md`; low high-frequency risk
- Audio files: music → `composition/assets/music/`; SFX chosen by Hyperframes into `assets/`

## Voiceover
- Enabled. `af_heart` via `npx hyperframes tts`; output `composition/assets/voiceover.wav`
- Script in brag-plan.md; flex scenes to the WAV, never past 25s

## Captions
- Five drops bottom-left synced to VO lines (text in brag-plan.md § Captions)

## Hyperframes Instructions
Load `hyperframes`, `hyperframes-registry`, `hyperframes-cli`, `media-use`.

Requirements:
- Real UI recreation: the storm chips and the mesh travel
- All text readable; reading floors honored
- 15–25s; flex to VO
- Music/SFX layer present; music ducks (constant low under VO)
- Beat locks: 1–2 strong cues (±0.15s); sequential ticks snap to beats (±0.10s) where it helps
- No audio-reactive visuals
- `hyperframes check` before render — fix every error including contrast
- Local only
