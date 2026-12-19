# Bundled offline soundfonts

Source: paulrosen/midi-js-soundfonts, commit cbd6b6f6d1af89ebfb69402860741288f08ff8b7, FluidR3_GM.

https://github.com/paulrosen/midi-js-soundfonts/tree/cbd6b6f6d1af89ebfb69402860741288f08ff8b7/FluidR3_GM

The piano bank was verified against a local copy of these upstream samples; other banks were downloaded directly from the same upstream commit. The JavaScript object wrappers have been converted to JSON without changing their MP3 data. Playback fetches these files only from the local app, not a public soundfont CDN.

FluidR3_GM samples: Frank Wen and contributors, Creative Commons Attribution 3.0 (https://creativecommons.org/licenses/by/3.0/). Conversion tooling/repository: Benjamin Gleitzman, MIT, see LICENSE.txt. Please retain these credits when distributing the application.

Choir playback is sampled vowel sound, not generated singing, pronunciation, or singer cloning. Percussion is synthesized locally by Web Audio.

## Pop voice

`pop_voice.json` is a separate, optional, local rehearsal instrument. Its sustained vowels come from Julia Wilkins, Prem Seetharaman, Alison Wahl and Bryan Pardo (2018), [VocalSet: A Singing Voice Dataset, v1.2](https://zenodo.org/records/1442513), ISMIR 2018, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The derived bank is distributed under the same license. The original long straight recordings were obtained from the [VocalSet subset archived by mblackman](https://github.com/mblackman/vocalset-vowel-voicebanks/tree/c48ab544e94e9788fec11be52b365026bb4a017c/source/vocalset).

Coro selected, trimmed, tuned, resampled, leveled and looped the recordings. The bass includes a reinforced fundamental. Each key contains a section, vowel and sounding pitch. Lead samples use f2, f5 and f8, section samples use m4, m3 and f8, and bass uses m8. The 61 mono 16 kHz PCM clips are short vowels without words. No input songs or user recordings are bundled.
