# Changelog

All notable changes to the Nix Super Skill will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.8.2](https://github.com/enerBydev/nix-super-skill/compare/v0.8.1...v0.8.2) (2026-12-20)


### Maintenance

* ignore the nixos-config path ([071dd7a](https://github.com/enerBydev/nix-super-skill/commit/071dd7a5cedac2860b78eb5fedfb163b9b9274ce))
* ignore the nixos-config path ([99c0b25](https://github.com/enerBydev/nix-super-skill/commit/99c0b2539273d68b143b011064f15197015c4f8f))

## [0.8.1](https://github.com/enerBydev/nix-super-skill/compare/v0.8.0...v0.8.1) (2026-12-19)


### Bug Fixes

* **gemini:** register MCP servers where agy reads them ([#201](https://github.com/enerBydev/nix-super-skill/issues/201)) ([8c00628](https://github.com/enerBydev/nix-super-skill/commit/8c00628c262dd0917494d33a3f53574f2d236c4b))
* **mcp:** executable bin, eval timeout and actionable startup errors ([#202](https://github.com/enerBydev/nix-super-skill/issues/202)) ([0d7004f](https://github.com/enerBydev/nix-super-skill/commit/0d7004f463d480ae6cae78a9b842353e9407b4b0)), refs [#187](https://github.com/enerBydev/nix-super-skill/issues/187) [#189](https://github.com/enerBydev/nix-super-skill/issues/189)


### Performance

* **mcp:** answer initialize before building the skill context ([#206](https://github.com/enerBydev/nix-super-skill/issues/206)) ([fdc3876](https://github.com/enerBydev/nix-super-skill/commit/fdc3876bf403dcb54de3b4e817ec71c1d3313f02))


### Documentation

* **release:** refresh the checklist for 0.8.1 ([748bd2f](https://github.com/enerBydev/nix-super-skill/commit/748bd2ffcf310cf72c35aa0f5bdeb0555b7e4862))


### Tests

* **host:** add a repeatable Claude Code host check ([#185](https://github.com/enerBydev/nix-super-skill/issues/185)) ([#197](https://github.com/enerBydev/nix-super-skill/issues/197)) ([de909d6](https://github.com/enerBydev/nix-super-skill/commit/de909d68fe1f5e6734ef378a50d8026b4ab8b40b))
* **host:** prove that Codex loads the managed AGENTS.md block ([#204](https://github.com/enerBydev/nix-super-skill/issues/204)) ([39c947a](https://github.com/enerBydev/nix-super-skill/commit/39c947a0496e891e78e569085e10f234fa1f0a63))
* replace fixed synchronization sleeps with deterministic waits ([#190](https://github.com/enerBydev/nix-super-skill/issues/190)) ([#205](https://github.com/enerBydev/nix-super-skill/issues/205)) ([ef2bc1b](https://github.com/enerBydev/nix-super-skill/commit/ef2bc1bdf00bb688c03a551f72fb5b9f268eb9ae))


### Continuous Integration

* **deps:** bump googleapis/release-please-action ([#177](https://github.com/enerBydev/nix-super-skill/issues/177)) ([23cb656](https://github.com/enerBydev/nix-super-skill/commit/23cb656b5a55ee2ccd2998c7f97217f74592d8e8))


### Maintenance

* **deps-dev:** bump @types/node-cron from 3.0.11 to 4.6.0 ([#176](https://github.com/enerBydev/nix-super-skill/issues/176)) ([2891f15](https://github.com/enerBydev/nix-super-skill/commit/2891f15c863d9e6e365f39c75a11461ac785e20d))
* merge main into develop after v0.8.0 ([b6b5840](https://github.com/enerBydev/nix-super-skill/commit/b6b5840b406b17d77ec8182018ed667eb5e608ab))
* **release:** promote 0.8.1 to main ([74705bb](https://github.com/enerBydev/nix-super-skill/commit/74705bb2f3d2ff9926b0547efc0b2d0c8f231798))
* sync main into develop after v0.8.0 ([0fccc94](https://github.com/enerBydev/nix-super-skill/commit/0fccc94c2d7dfb8dd9268a182ed0a15d811373fb))

## [0.8.0](https://github.com/enerBydev/nix-super-skill/compare/v0.7.0...v0.8.0) (2026-12-19)


### Features

* **activation:** tool-first SKILL.md and MCP instructions ([#160](https://github.com/enerBydev/nix-super-skill/issues/160)) ([26fd7af](https://github.com/enerBydev/nix-super-skill/commit/26fd7af42a258faa9afaf23cf455df2ec340df7b))
* **claude:** install command files, strict JSON and opt-in prompt hook ([#191](https://github.com/enerBydev/nix-super-skill/issues/191)) ([456ff21](https://github.com/enerBydev/nix-super-skill/commit/456ff21d8acf826a195d17b1f4f5d1e1647e7367))
* **direnv:** generate .envrc and optional direnv exec ([#179](https://github.com/enerBydev/nix-super-skill/issues/179)) ([3478a38](https://github.com/enerBydev/nix-super-skill/commit/3478a3826aa9e61619a8ee081df5ff800f43b076)), closes [#165](https://github.com/enerBydev/nix-super-skill/issues/165)
* **install:** add Gemini host support (unverified) ([#183](https://github.com/enerBydev/nix-super-skill/issues/183)) ([f473652](https://github.com/enerBydev/nix-super-skill/commit/f473652243f9faad8f525eda38424b35f27e33ee))
* **install:** register plugin and instruction blocks ([#174](https://github.com/enerBydev/nix-super-skill/issues/174)) ([2641932](https://github.com/enerBydev/nix-super-skill/commit/264193231545898cac59b8a45c5ca581c6e0f3c1))
* **mcp:** register nix-workflow prompt and skill resources ([#162](https://github.com/enerBydev/nix-super-skill/issues/162)) ([#178](https://github.com/enerBydev/nix-super-skill/issues/178)) ([7386dd1](https://github.com/enerBydev/nix-super-skill/commit/7386dd1320a6a6fbe1019b8c51e10946ba56479b))
* **plugin:** OpenCode V2 activation plugin entry ([#161](https://github.com/enerBydev/nix-super-skill/issues/161)) ([86fc4d2](https://github.com/enerBydev/nix-super-skill/commit/86fc4d2e1c085a95b8a631fa0a5e4a6fc874c57d))


### Bug Fixes

* **tools:** drop unregistered nix.flake.lock duplicate ([#186](https://github.com/enerBydev/nix-super-skill/issues/186)) ([76f74b1](https://github.com/enerBydev/nix-super-skill/commit/76f74b152c1d951e0a4b97acb95817cb5af3d97c))


### Documentation

* **hosts:** reconcile matrix with landed Claude and Gemini support ([#192](https://github.com/enerBydev/nix-super-skill/issues/192)) ([c5b207e](https://github.com/enerBydev/nix-super-skill/commit/c5b207e5c4c54706ea1c739204cc41bb53da311c))


### Tests

* **host:** add deterministic OpenCode activation proof ([#181](https://github.com/enerBydev/nix-super-skill/issues/181)) ([a2b9361](https://github.com/enerBydev/nix-super-skill/commit/a2b9361b6ed0c008f88a394c8fa9cd35f2f06ed9))
* **mining:** wait for search start instead of a fixed sleep ([#188](https://github.com/enerBydev/nix-super-skill/issues/188)) ([8503f30](https://github.com/enerBydev/nix-super-skill/commit/8503f30b239471212c1167513d94f0cf858e5423)), closes [#180](https://github.com/enerBydev/nix-super-skill/issues/180)


### Maintenance

* merge main into develop after v0.7.0 ([fa21636](https://github.com/enerBydev/nix-super-skill/commit/fa21636ab051567661e4a0b2e646d04544d1ad41))
* **release:** promote 0.8.0 to main ([17235ba](https://github.com/enerBydev/nix-super-skill/commit/17235ba2b48af6f35baa29f9a2252ecbe0a6874a))
* sync main into develop after v0.7.0 ([534d9d4](https://github.com/enerBydev/nix-super-skill/commit/534d9d4f24ce40cefc49db3048949c4620b10aeb))

## [0.7.0](https://github.com/enerBydev/nix-super-skill/compare/v0.6.0...v0.7.0) (2026-12-13)


### Features

* **cli:** add nix-super-skill install for plug-and-play setup ([#152](https://github.com/enerBydev/nix-super-skill/issues/152)) ([2f0c2df](https://github.com/enerBydev/nix-super-skill/commit/2f0c2df74073c97d8eabd6f4c2c15df0142c21ad))
* **knowledge:** bootstrap the packaged knowledge index on first use ([#153](https://github.com/enerBydev/nix-super-skill/issues/153)) ([e7df0f2](https://github.com/enerBydev/nix-super-skill/commit/e7df0f2bbfc58e2cd2f72ed7cce34fcc41902855))
* **nix:** add nix.develop to run commands inside nix develop ([#148](https://github.com/enerBydev/nix-super-skill/issues/148)) ([31582c1](https://github.com/enerBydev/nix-super-skill/commit/31582c1bdf115fe78833a0a5d614c71d1b1e442a))
* **option:** fall back to a local nixpkgs evaluation when nixos-option is missing ([#150](https://github.com/enerBydev/nix-super-skill/issues/150)) ([15118be](https://github.com/enerBydev/nix-super-skill/commit/15118be6b199c0682fdc92e5cced332460198ba2))


### Bug Fixes

* **pipeline:** make new-project Python work end-to-end with safe target paths ([#151](https://github.com/enerBydev/nix-super-skill/issues/151)) ([118c67d](https://github.com/enerBydev/nix-super-skill/commit/118c67d29d07301add8091200a5d40fae2769c5e))
* **skill:** ship OpenCode-discoverable SKILL.md and document real install ([#146](https://github.com/enerBydev/nix-super-skill/issues/146)) ([#146](https://github.com/enerBydev/nix-super-skill/issues/146)) ([bc358ee](https://github.com/enerBydev/nix-super-skill/commit/bc358ee01b333a4572c77e9f96070f0099550858))


### Documentation

* **skill:** rewrite SKILL.md as an actionable MCP quickstart ([#149](https://github.com/enerBydev/nix-super-skill/issues/149)) ([2c7393c](https://github.com/enerBydev/nix-super-skill/commit/2c7393cec41c1924c12291797d6137ce592084f0))


### Maintenance

* merge main into develop after v0.6.0 ([e928d1c](https://github.com/enerBydev/nix-super-skill/commit/e928d1c30fa3f3bfa8f2c1a9156269443cfcef86))
* prepare 0.7.0 release ([29dc997](https://github.com/enerBydev/nix-super-skill/commit/29dc99764dc958c4c93ae477f3490121b7e72779))
* sync main into develop after v0.6.0 ([e2f6740](https://github.com/enerBydev/nix-super-skill/commit/e2f674016bd5234f68dd84c4e86ac46bdf7fdf0b))

## [0.6.0](https://github.com/enerBydev/nix-super-skill/compare/v0.5.0...v0.6.0) (2026-12-11)


### Features

* **vector-store:** make SQLite the default backend with safe JSON fallback ([#142](https://github.com/enerBydev/nix-super-skill/issues/142)) ([58befc3](https://github.com/enerBydev/nix-super-skill/commit/58befc30db550b5e1d23d230c7e26f68a8321fd0))


### Bug Fixes

* **ci:** serialize graph first-open and stabilize host matrix ([#139](https://github.com/enerBydev/nix-super-skill/issues/139)) ([c8a982f](https://github.com/enerBydev/nix-super-skill/commit/c8a982fd0b7cce744bac2bca66eea034e5c9a3ca))
* **core:** validate pipeline interpolation and destructive tool contracts ([#140](https://github.com/enerBydev/nix-super-skill/issues/140)) ([69074cc](https://github.com/enerBydev/nix-super-skill/commit/69074ccf9dc5c4f7aa3cb122b0e3e844f1331d6d))
* **mcp:** enforce lifecycle and return structured argument errors ([#141](https://github.com/enerBydev/nix-super-skill/issues/141)) ([022b904](https://github.com/enerBydev/nix-super-skill/commit/022b90421a91cbcc2071857c5674a646b41774e4)), closes [#131](https://github.com/enerBydev/nix-super-skill/issues/131)
* **mcp:** keep stdio protocol channel clean and survive transport failures ([#138](https://github.com/enerBydev/nix-super-skill/issues/138)) ([dee0713](https://github.com/enerBydev/nix-super-skill/commit/dee07135eee3047c9594a5f05a4978bedc57df90)), closes [#127](https://github.com/enerBydev/nix-super-skill/issues/127)
* patch protobufjs advisories ([#137](https://github.com/enerBydev/nix-super-skill/issues/137)) ([208cb65](https://github.com/enerBydev/nix-super-skill/commit/208cb65edc5efb7ece717601b13f1f29f2954c2f))
* **tools:** repair broken generators, schemas, and defaults ([#135](https://github.com/enerBydev/nix-super-skill/issues/135)) ([9d5d0a7](https://github.com/enerBydev/nix-super-skill/commit/9d5d0a7a11a650cc802fcb8952cdb096514f5e52))
* **vector-store:** make SQLite migration atomic and lock ownership safe ([#136](https://github.com/enerBydev/nix-super-skill/issues/136)) ([50cae00](https://github.com/enerBydev/nix-super-skill/commit/50cae006db032505f5cce9f33484174969b3ae19))


### Documentation

* **skill:** complete tool inventory and usage contract ([#134](https://github.com/enerBydev/nix-super-skill/issues/134)) ([3adda20](https://github.com/enerBydev/nix-super-skill/commit/3adda2076e1811afa6baa4e9881a9a245d00752a)), closes [#132](https://github.com/enerBydev/nix-super-skill/issues/132)


### Maintenance

* merge main into develop after v0.5.0 ([5b273d6](https://github.com/enerBydev/nix-super-skill/commit/5b273d6cc7f41536110b950a33a608e9f11895cc))
* prepare 0.6.0 release ([ac47f61](https://github.com/enerBydev/nix-super-skill/commit/ac47f616eab2bb5a6e217c2923dccb4f8b6f90e1))
* sync main into develop after v0.5.0 ([a6ce9ce](https://github.com/enerBydev/nix-super-skill/commit/a6ce9ce4f8bcc9624f9ea03b4a633afd5bacce7d))

## [0.5.0](https://github.com/enerBydev/nix-super-skill/compare/v0.4.0...v0.5.0) (2026-12-10)


### Features

* **vector-store:** add SQLite backend with JSON migration ([#122](https://github.com/enerBydev/nix-super-skill/issues/122)) ([132d78e](https://github.com/enerBydev/nix-super-skill/commit/132d78e716115269d0ef79b34fb04ab76f68d750))


### Tests

* raise peripheral coverage for MCP/REST servers, CLI and updater tools ([#123](https://github.com/enerBydev/nix-super-skill/issues/123)) ([fc66ad7](https://github.com/enerBydev/nix-super-skill/commit/fc66ad7949db716ab87b6954ab92659fc0aef3a8))


### Continuous Integration

* **updaters:** index the scheduled mining artifact when present ([#121](https://github.com/enerBydev/nix-super-skill/issues/121)) ([6c12354](https://github.com/enerBydev/nix-super-skill/commit/6c123548bd0d5b36bbf09a6c6904df9bbd37a9ae))


### Maintenance

* merge main into develop after v0.4.0 ([a75d557](https://github.com/enerBydev/nix-super-skill/commit/a75d55764658e82b151e0ed0be86fcc7a19d6b11))
* prepare 0.5.0 release ([928a267](https://github.com/enerBydev/nix-super-skill/commit/928a267d64b00cbaac52f39beff5e015b0a76093))
* sync main into develop after v0.4.0 ([544dc3f](https://github.com/enerBydev/nix-super-skill/commit/544dc3f9624a8aadf2f8c2ef6f807e74c2568870))

## [0.4.0](https://github.com/enerBydev/nix-super-skill/compare/v0.3.0...v0.4.0) (2026-12-09)


### Features

* **core:** index NixOS modules from a bounded directory ([#114](https://github.com/enerBydev/nix-super-skill/issues/114)) ([4c6e576](https://github.com/enerBydev/nix-super-skill/commit/4c6e576925eb15322912b64d6c7140c068f949e1))
* **hosts:** validate Codex MCP and tools through app-server ([#111](https://github.com/enerBydev/nix-super-skill/issues/111)) ([1f004ed](https://github.com/enerBydev/nix-super-skill/commit/1f004ed7ea90f04eb402046e444a015b27c4922a))
* **knowledge:** connect mined GitHub examples to Example nodes ([#102](https://github.com/enerBydev/nix-super-skill/issues/102)) ([#115](https://github.com/enerBydev/nix-super-skill/issues/115)) ([7bde464](https://github.com/enerBydev/nix-super-skill/commit/7bde464f7188626a7f5a22f1522dc9cb9cbdec91))
* **knowledge:** make vector similarity cutoff configurable ([#109](https://github.com/enerBydev/nix-super-skill/issues/109)) ([5997548](https://github.com/enerBydev/nix-super-skill/commit/59975483679865f043744dea8a4a077181e6802d)), closes [#94](https://github.com/enerBydev/nix-super-skill/issues/94)


### Bug Fixes

* **core:** apply topK and graphDepth query configuration ([#108](https://github.com/enerBydev/nix-super-skill/issues/108)) ([e13bcdb](https://github.com/enerBydev/nix-super-skill/commit/e13bcdb077e31e8d1af74b24c473d7ca075b8fca))
* **core:** recover unreadable lock files left by a crashed process ([#103](https://github.com/enerBydev/nix-super-skill/issues/103)) ([513131b](https://github.com/enerBydev/nix-super-skill/commit/513131b84130b7f698f0fe59a8b3f86c43f2ebfd)), closes [#90](https://github.com/enerBydev/nix-super-skill/issues/90)
* **core:** reject unsupported GraphDB.query Cypher calls ([#112](https://github.com/enerBydev/nix-super-skill/issues/112)) ([8b18b08](https://github.com/enerBydev/nix-super-skill/commit/8b18b087e433d205d66d4a7164b8a4525fc11ccb))
* **mining:** keep document identity stable across source revisions ([#105](https://github.com/enerBydev/nix-super-skill/issues/105)) ([206ee26](https://github.com/enerBydev/nix-super-skill/commit/206ee26d79cda996e79cf357ab3dde7cd74682e0))
* **mining:** withhold tombstones when enumeration is incomplete ([#104](https://github.com/enerBydev/nix-super-skill/issues/104)) ([4b980ee](https://github.com/enerBydev/nix-super-skill/commit/4b980eefa0d88902e8e7045b53cb7271c3738342))
* **updaters:** remove always-failing legacy nixpkgs and GitHub jobs ([#106](https://github.com/enerBydev/nix-super-skill/issues/106)) ([4a29fd1](https://github.com/enerBydev/nix-super-skill/commit/4a29fd1a140879e3ce4507b312f5ae3d0eb53e12))


### Documentation

* **knowledge:** reconcile mining status and drop constant embedder guard ([#113](https://github.com/enerBydev/nix-super-skill/issues/113)) ([bea9275](https://github.com/enerBydev/nix-super-skill/commit/bea92752ae19813e681d29c371b51b6a128c62a4))
* sync internal documentation after 0.3.0 ([#88](https://github.com/enerBydev/nix-super-skill/issues/88)) ([0cfb96d](https://github.com/enerBydev/nix-super-skill/commit/0cfb96d3f4fef00d8688b797885684feddc5da11))


### Tests

* **integrations:** raise behavioral coverage of peripheral tool modules ([#116](https://github.com/enerBydev/nix-super-skill/issues/116)) ([ab90d9b](https://github.com/enerBydev/nix-super-skill/commit/ab90d9b8356364a473227ec14f580f2e36c895ec))


### Continuous Integration

* **updaters:** add opt-in scheduled GitHub mining ([#110](https://github.com/enerBydev/nix-super-skill/issues/110)) ([bf56fd4](https://github.com/enerBydev/nix-super-skill/commit/bf56fd44a34d048a947ef8a22002f4160f39ad02))
* **updaters:** schedule bounded nixpkgs metadata mining ([#117](https://github.com/enerBydev/nix-super-skill/issues/117)) ([e196769](https://github.com/enerBydev/nix-super-skill/commit/e196769ce065535284220863ec09abc466ba2f93))


### Maintenance

* merge main into develop after v0.3.0 ([04850ce](https://github.com/enerBydev/nix-super-skill/commit/04850cec9b590def4adebefa904a387484b42042))
* prepare 0.4.0 release ([b63ecb0](https://github.com/enerBydev/nix-super-skill/commit/b63ecb0b16e55ad566247fa0e58d06ce114024b1))
* sync main into develop after v0.3.0 ([97ebdb9](https://github.com/enerBydev/nix-super-skill/commit/97ebdb90f46d9687f755acec09eee16196090332))

## [0.3.0](https://github.com/enerBydev/nix-super-skill/compare/v0.2.3...v0.3.0) (2026-12-08)


### Features

* add bounded GitHub source miner ([#65](https://github.com/enerBydev/nix-super-skill/issues/65)) ([dd58568](https://github.com/enerBydev/nix-super-skill/commit/dd58568077f5b1e21138d5d284fb58be900965f9))
* add mining provenance and sync foundations ([#64](https://github.com/enerBydev/nix-super-skill/issues/64)) ([531b80f](https://github.com/enerBydev/nix-super-skill/commit/531b80f99af400be57f11057d03bd8d64ae75ab0))
* add nixpkgs metadata source miner ([#69](https://github.com/enerBydev/nix-super-skill/issues/69)) ([2b6e9b4](https://github.com/enerBydev/nix-super-skill/commit/2b6e9b4430cf0e3354cd424ee8695fb8f90efeb0))
* fuse graph and vector rankings ([#72](https://github.com/enerBydev/nix-super-skill/issues/72)) ([e851dab](https://github.com/enerBydev/nix-super-skill/commit/e851dab102eacb5b64d77142c4a1a15bc8841bb1))
* implement embedded SQLite graph backend ([#71](https://github.com/enerBydev/nix-super-skill/issues/71)) ([7d95724](https://github.com/enerBydev/nix-super-skill/commit/7d957248133b3247fc535e65f32848beb856a7f4))
* index mined documents with provenance ([#70](https://github.com/enerBydev/nix-super-skill/issues/70)) ([2b14f34](https://github.com/enerBydev/nix-super-skill/commit/2b14f343432dc49e23a18ad1fbc7a21dabf5b58a))
* schedule source miners through updater registry and CLI ([#85](https://github.com/enerBydev/nix-super-skill/issues/85)) ([a3b0a1b](https://github.com/enerBydev/nix-super-skill/commit/a3b0a1baa7a7f630fb1a71c147424dca81452659))


### Bug Fixes

* lock vector store writes across processes ([#73](https://github.com/enerBydev/nix-super-skill/issues/73)) ([93fc480](https://github.com/enerBydev/nix-super-skill/commit/93fc4801eb6a517dd6cb93d09da561b86357394a))
* use the verified npm CLI for trusted publishing ([#66](https://github.com/enerBydev/nix-super-skill/issues/66)) ([088758d](https://github.com/enerBydev/nix-super-skill/commit/088758d82d918c4ce67a800825c4b7aeaae4c664))


### Documentation

* document host execution matrix and add check script ([#82](https://github.com/enerBydev/nix-super-skill/issues/82)) ([0842841](https://github.com/enerBydev/nix-super-skill/commit/0842841bf3bbfdcd7cfdccf2a9c4b95e7c62b072)), closes [#77](https://github.com/enerBydev/nix-super-skill/issues/77)
* document real host integration status ([#61](https://github.com/enerBydev/nix-super-skill/issues/61)) ([ae69b43](https://github.com/enerBydev/nix-super-skill/commit/ae69b43dbaf948d77d8932949c9501e028d474dd))
* prepare next release checklist and changelog review ([#81](https://github.com/enerBydev/nix-super-skill/issues/81)) ([f8f638f](https://github.com/enerBydev/nix-super-skill/commit/f8f638fc71c436334d0fd57aa1c081c1034127b2))
* update internal documentation pointer ([#74](https://github.com/enerBydev/nix-super-skill/issues/74)) ([ff4b964](https://github.com/enerBydev/nix-super-skill/commit/ff4b964460c667e823f1df5a1f8dee074507fbc4))


### Tests

* benchmark vector store scale limits and document migration trigger ([#79](https://github.com/enerBydev/nix-super-skill/issues/79)) ([#83](https://github.com/enerBydev/nix-super-skill/issues/83)) ([f577212](https://github.com/enerBydev/nix-super-skill/commit/f577212b28337c63e45a9e6b791b2a1dc62a6a67))
* cover updater failure and recovery e2e ([#62](https://github.com/enerBydev/nix-super-skill/issues/62)) ([13a696a](https://github.com/enerBydev/nix-super-skill/commit/13a696a3170e2268df6be48a822619ab174f0900))
* measure steady-state tool latency ([#75](https://github.com/enerBydev/nix-super-skill/issues/75)) ([7b655ac](https://github.com/enerBydev/nix-super-skill/commit/7b655ac5b20f91a19fea966f31f151c98a231250))


### Maintenance

* merge main into develop after v0.2.3 ([23108b3](https://github.com/enerBydev/nix-super-skill/commit/23108b363de600cd2bc38043e734860297dd4fcb))
* merge main into develop after v0.2.3 npm fix ([6821f88](https://github.com/enerBydev/nix-super-skill/commit/6821f8830005056e73444688a1b2d4fc2c8026a1))
* prepare 0.3.0 release ([103b67d](https://github.com/enerBydev/nix-super-skill/commit/103b67df2a69c02559c22012e67da9542b2def6c))
* record TypeScript 7 readiness block ([#84](https://github.com/enerBydev/nix-super-skill/issues/84)) ([3312a29](https://github.com/enerBydev/nix-super-skill/commit/3312a29ce019d3cda2caf25af729769b2c4cbf80))
* sync main into develop after npm Trusted Publishing fix ([cae5a0e](https://github.com/enerBydev/nix-super-skill/commit/cae5a0e32702a07ba9f91886fd7120b91ff516bc))
* sync main into develop after v0.2.3 ([1f1c754](https://github.com/enerBydev/nix-super-skill/commit/1f1c7543e58cce55e1affb7c02d8623dc3bb9ab4))

## [0.2.3](https://github.com/enerBydev/nix-super-skill/compare/v0.2.2...v0.2.3) (2026-12-08)


### Bug Fixes

* align skill usage contract with runtime ([07a8692](https://github.com/enerBydev/nix-super-skill/commit/07a86927d318c9e585fbc57cd282a525529b0334))
* preserve skill usage contract across releases ([0948faf](https://github.com/enerBydev/nix-super-skill/commit/0948faf75af32bfd0955ff05a54d4c1253ebb3e0))
* preserve skill usage contract across releases ([be4569f](https://github.com/enerBydev/nix-super-skill/commit/be4569ffba915a6e0e5641f263a667b0f55a6535))
* scope CI concurrency by event ([e6b8b4c](https://github.com/enerBydev/nix-super-skill/commit/e6b8b4c99f9288ea963af352cff27296e17c9baa))


### Documentation

* define packaged skill usage contract ([#53](https://github.com/enerBydev/nix-super-skill/issues/53)) ([d02e047](https://github.com/enerBydev/nix-super-skill/commit/d02e0474f30feef89dfebec643aae8da6a5a8bab))


### Continuous Integration

* deduplicate pull request workflows ([#46](https://github.com/enerBydev/nix-super-skill/issues/46)) ([28b2fc5](https://github.com/enerBydev/nix-super-skill/commit/28b2fc5179c718c60a82acfea9dd024634ab124f))
* **deps:** bump actions/setup-node ([#49](https://github.com/enerBydev/nix-super-skill/issues/49)) ([4ac8c8a](https://github.com/enerBydev/nix-super-skill/commit/4ac8c8acf8603f8a6ebf33e8493ab14a200306d2))
* generate complete back-merge PR descriptions ([#45](https://github.com/enerBydev/nix-super-skill/issues/45)) ([543d913](https://github.com/enerBydev/nix-super-skill/commit/543d9137057b80386f123c32aa3ef90a8047be44))
* install upstream Nix without FlakeHub login ([#50](https://github.com/enerBydev/nix-super-skill/issues/50)) ([430b62a](https://github.com/enerBydev/nix-super-skill/commit/430b62aeaa4528ea48a9cd7568fe3e7174dd50d7))
* keep CodeRabbit feedback advisory ([#47](https://github.com/enerBydev/nix-super-skill/issues/47)) ([acbd036](https://github.com/enerBydev/nix-super-skill/commit/acbd036259c8625c2d3f15652d7affcee1bb8d95))


### Maintenance

* merge main into develop after v0.2.2 ([dfae8c0](https://github.com/enerBydev/nix-super-skill/commit/dfae8c0d835d13938f2dceaeedbdcffb58957637))
* prepare 0.2.3 release ([42a1dd2](https://github.com/enerBydev/nix-super-skill/commit/42a1dd202837fd1c1b0f09146c93abfdc7b8fbf2))
* record reviewed install script policy ([#51](https://github.com/enerBydev/nix-super-skill/issues/51)) ([1504017](https://github.com/enerBydev/nix-super-skill/commit/150401787dfc2bb41bb27e226c0e864c5d3673d9))
* sync main into develop after v0.2.2 ([b177d71](https://github.com/enerBydev/nix-super-skill/commit/b177d71821e6af4185e301d1bb4f0c592253bea8))
* update OpenTelemetry and TypeScript ESLint ([#52](https://github.com/enerBydev/nix-super-skill/issues/52)) ([b16b595](https://github.com/enerBydev/nix-super-skill/commit/b16b595c74350c703b1067af4877c3d2af81c21b))

## [0.2.2](https://github.com/enerBydev/nix-super-skill/compare/v0.2.1...v0.2.2) (2026-12-05)


### Continuous Integration

* skip optional ONNX CUDA downloads ([#41](https://github.com/enerBydev/nix-super-skill/issues/41)) ([ee4957f](https://github.com/enerBydev/nix-super-skill/commit/ee4957f5217d524c6a46beead92b0275eb0de582))


### Maintenance

* eliminate deprecated dependency warnings ([#40](https://github.com/enerBydev/nix-super-skill/issues/40)) ([d794a38](https://github.com/enerBydev/nix-super-skill/commit/d794a38932058c4ffa6c917a5274fbf148ca1068))
* merge main into develop after v0.2.1 ([a5f8caa](https://github.com/enerBydev/nix-super-skill/commit/a5f8caacfcd987445c91bc3297c33f9314bf0486))
* prepare 0.2.2 release ([91907c4](https://github.com/enerBydev/nix-super-skill/commit/91907c4a319fb8c9d7d4c804c8dbbe8d6b9a4ff7))
* sync main into develop after v0.2.1 ([077c9bb](https://github.com/enerBydev/nix-super-skill/commit/077c9bbb3ef9632400562b33afe65281ad3fbcd2))

## [0.2.1](https://github.com/enerBydev/nix-super-skill/compare/v0.2.0...v0.2.1) (2026-12-05)


### Bug Fixes

* allow npm registry propagation time ([5a0421c](https://github.com/enerBydev/nix-super-skill/commit/5a0421c2b029cc3d7790e1ec04b4eb4ba35e5027))
* allow npm registry propagation time ([165da56](https://github.com/enerBydev/nix-super-skill/commit/165da56ecc6233f7a532525b86486ebbfda5d8e1))
* install npm CLI in writable prefix ([241ef37](https://github.com/enerBydev/nix-super-skill/commit/241ef37c04dcf7807c05a36e9bec75b50915bf61))
* install npm CLI in writable prefix ([a5f6b54](https://github.com/enerBydev/nix-super-skill/commit/a5f6b54094dea71226f1136eb6f92de2d521417e))


### Documentation

* record npm publication and hotfix validation ([#31](https://github.com/enerBydev/nix-super-skill/issues/31)) ([9d4b13e](https://github.com/enerBydev/nix-super-skill/commit/9d4b13ef3f6c99ed9c8ed8b62f4b4bbe6feb6072))
* record npm release evidence ([bca0f7f](https://github.com/enerBydev/nix-super-skill/commit/bca0f7f25d7ca09109d7163fb72ed1db1c8b1ef6))


### Continuous Integration

* **deps:** bump the actions group across 1 directory with 4 updates ([#21](https://github.com/enerBydev/nix-super-skill/issues/21)) ([c335885](https://github.com/enerBydev/nix-super-skill/commit/c33588546f947a92d2299b9d4113fa9503bd0afe))


### Maintenance

* merge main into develop after v0.2.0 ([b753e06](https://github.com/enerBydev/nix-super-skill/commit/b753e068c6a64cb96edd710f560bcacf45a668ea))
* remediate dependency advisories ([0098cdd](https://github.com/enerBydev/nix-super-skill/commit/0098cdd28ac08337d344e13071f794a848d6ad15))
* remediate transitive dependency advisories ([#36](https://github.com/enerBydev/nix-super-skill/issues/36)) ([946e675](https://github.com/enerBydev/nix-super-skill/commit/946e67563dbe4806784079a137b677ed85a132e3))
* sync main into develop after v0.2.0 ([2d90c67](https://github.com/enerBydev/nix-super-skill/commit/2d90c675419f2bed346b8675d520f942b92f6243))
* sync npm release hotfixes into develop ([164bdcf](https://github.com/enerBydev/nix-super-skill/commit/164bdcf26c7107a999c906d6964d5d8ceae65d99))
* sync npm release hotfixes into develop ([57981a1](https://github.com/enerBydev/nix-super-skill/commit/57981a12a5dce63e099813a061110a35a3fb2df7))
* upgrade fastify to fix request validation advisories ([#34](https://github.com/enerBydev/nix-super-skill/issues/34)) ([fa3389d](https://github.com/enerBydev/nix-super-skill/commit/fa3389d1b6899374488602f65f2a4b5e36241260))
* upgrade pino for runtime compatibility ([#37](https://github.com/enerBydev/nix-super-skill/issues/37)) ([7302278](https://github.com/enerBydev/nix-super-skill/commit/7302278b8eaaebcc11d4394afdc004591d794638))
* upgrade vitest and coverage to fix critical advisories ([#33](https://github.com/enerBydev/nix-super-skill/issues/33)) ([e63c574](https://github.com/enerBydev/nix-super-skill/commit/e63c574122b411b5326b13e81a3f78b48f79e4fb))
* upgrade zod to fix collection validation advisory ([#35](https://github.com/enerBydev/nix-super-skill/issues/35)) ([d3beb78](https://github.com/enerBydev/nix-super-skill/commit/d3beb78a8baea02f2048aaa6f8302ccda43668bd))

## [0.2.0](https://github.com/enerBydev/nix-super-skill/compare/v0.1.0...v0.2.0) (2026-12-04)


### Features

* complete project generation workflows ([#6](https://github.com/enerBydev/nix-super-skill/issues/6)) ([bb795d9](https://github.com/enerBydev/nix-super-skill/commit/bb795d92ab49ff765c1103511a431a8472a68efa))
* harden execution, REST, and pipeline dry-runs ([#4](https://github.com/enerBydev/nix-super-skill/issues/4)) ([e2692f0](https://github.com/enerBydev/nix-super-skill/commit/e2692f0bea8fc8528a972894466285b98ba719a5))
* improve embeddings, retrieval quality, and scheduling ([#7](https://github.com/enerBydev/nix-super-skill/issues/7)) ([b536d4d](https://github.com/enerBydev/nix-super-skill/commit/b536d4d6241ec2d61c336bf94a90c1f593382734))


### Documentation

* record final CI/CD validation ([#18](https://github.com/enerBydev/nix-super-skill/issues/18)) ([43ddd31](https://github.com/enerBydev/nix-super-skill/commit/43ddd31770d2021e7d532d3e47cd4ec8eeec3455))
* separate public and internal documentation ([#15](https://github.com/enerBydev/nix-super-skill/issues/15)) ([cafe6b3](https://github.com/enerBydev/nix-super-skill/commit/cafe6b31b6e985b12eaf3b9a90abbdfe07e193b6))
* synchronize final CI/CD evidence ([b22c83d](https://github.com/enerBydev/nix-super-skill/commit/b22c83d2d975891ce1ac69ff1a336bc10361d6e8))
* synchronize internal GitFlow runbooks ([#14](https://github.com/enerBydev/nix-super-skill/issues/14)) ([6769ff1](https://github.com/enerBydev/nix-super-skill/commit/6769ff1c06f308f31fc05cabc761b36b7fe85ede))


### Tests

* validate stdio clients and complete core coverage ([#8](https://github.com/enerBydev/nix-super-skill/issues/8)) ([80eb83d](https://github.com/enerBydev/nix-super-skill/commit/80eb83d7d98f0c4c09c9bd82f5c3501eb9ec1f5a))


### Continuous Integration

* align runtimes, coverage, and benchmarks ([#11](https://github.com/enerBydev/nix-super-skill/issues/11)) ([172b182](https://github.com/enerBydev/nix-super-skill/commit/172b18212c53ef7f4f4431c87009f26e5a02e250))
* enforce GitFlow branch topology ([#10](https://github.com/enerBydev/nix-super-skill/issues/10)) ([f916deb](https://github.com/enerBydev/nix-super-skill/commit/f916debe0583394acba9a41e7b1884ed85cb757e))
* gate npm publication and consolidate changelog ([#24](https://github.com/enerBydev/nix-super-skill/issues/24)) ([3755cf6](https://github.com/enerBydev/nix-super-skill/commit/3755cf66e4ada52c1eafe59fba5b4007a85e0da4))
* harden actions and release recovery ([#12](https://github.com/enerBydev/nix-super-skill/issues/12)) ([3c437ee](https://github.com/enerBydev/nix-super-skill/commit/3c437eea17ab513d5414dd77f65b4f71c204b12e))
* modernize workflows and release versioning ([#9](https://github.com/enerBydev/nix-super-skill/issues/9)) ([d2365b9](https://github.com/enerBydev/nix-super-skill/commit/d2365b91b3cf82f0a382e846c4bfe550289c79c4))
* prepare safe npm release flow ([3426699](https://github.com/enerBydev/nix-super-skill/commit/3426699ded2ac2dcbb5992c483fa15f555e99a1d))
* promote GitFlow and hardened automation ([711ba12](https://github.com/enerBydev/nix-super-skill/commit/711ba12e72bc4001cdf997338f2f1dd696f1db0d))
* publish npm releases with Trusted Publishing ([#3](https://github.com/enerBydev/nix-super-skill/issues/3)) ([fe60076](https://github.com/enerBydev/nix-super-skill/commit/fe6007658bc80b10c63a91865f3cc1e5c9a3dafe))
* standardize repository governance ([#13](https://github.com/enerBydev/nix-super-skill/issues/13)) ([8c3f7d9](https://github.com/enerBydev/nix-super-skill/commit/8c3f7d9fd006d2a34ad2f8384c19de5c7027baf2))

## [0.1.0](https://github.com/enerBydev/nix-super-skill/compare/v0.1.0...v0.1.0) (2026-12-02)


### Features

* complete Nix Super Skill implementation with all 7 phases ([faa603d](https://github.com/enerBydev/nix-super-skill/commit/faa603d989d4ea283fcd4d913bb7090010cbbeec))
* load and validate packaged YAML pipelines ([fed625a](https://github.com/enerBydev/nix-super-skill/commit/fed625a07210e7668d226c4d37093b4216bbbfce))
* persist vector knowledge and index documentation updates ([bcfae11](https://github.com/enerBydev/nix-super-skill/commit/bcfae11488a5fba10ae1205bf16aba620a92bd66))


### Bug Fixes

* add --extra-experimental-features nix-command to all Nix CLI commands ([dd9f032](https://github.com/enerBydev/nix-super-skill/commit/dd9f03299133d06ab13a4e2d29cf08b74ca14e92))
* add experimental features flags to all nix commands in nix-executor ([9e7dcd5](https://github.com/enerBydev/nix-super-skill/commit/9e7dcd55cb9e9fe0f5ce46ae7d65071794021db3))
* add Nix installation to Release workflow ([d530a5b](https://github.com/enerBydev/nix-super-skill/commit/d530a5b917cb6461b2bb3b5d6e8aaaa1f832c23a))
* add Nix verification step to Release workflow ([4d35850](https://github.com/enerBydev/nix-super-skill/commit/4d35850e0be04a2ef3563c63bae9e1675de9e435))
* align Nix executor with real CLI contracts ([0e652ed](https://github.com/enerBydev/nix-super-skill/commit/0e652edcff6886aec258df271deb4e8638521a45))
* configure Nix experimental features in /etc/nix/nix.conf for Release workflow ([f540f43](https://github.com/enerBydev/nix-super-skill/commit/f540f4370ee0b5274a1e64dcee1343475d3a6482))
* configure Nix experimental features in nix.conf for Release workflow ([9404d9d](https://github.com/enerBydev/nix-super-skill/commit/9404d9d38946acfa8b4ac76868d4ee25daa1bb08))
* configure Nix experimental features in nix.conf for Release workflow ([82c2deb](https://github.com/enerBydev/nix-super-skill/commit/82c2deb645c6bd9fc3df655eff2298b60d1a6f88))
* connect MCP integrations and validate SDK flows ([83967ce](https://github.com/enerBydev/nix-super-skill/commit/83967ce0cf44b0e4d76c38f05be620087f597852))
* connect pipeline tools and interpolate execution params ([082e161](https://github.com/enerBydev/nix-super-skill/commit/082e1613d34e86b772b7c23cf1b51b95b4aab77e))
* disable non-persistent scheduled updater simulation ([132adb5](https://github.com/enerBydev/nix-super-skill/commit/132adb5975d7780a7a9a44dab688003033415811))
* enable nix-command and flakes experimental features in Release workflow ([0f097e3](https://github.com/enerBydev/nix-super-skill/commit/0f097e35445a0b5499e5d343f5432baba160edbb))
* enforce tool schemas before execution ([e163a14](https://github.com/enerBydev/nix-super-skill/commit/e163a14379a2666387ead0080a236bde56152c63))
* fix ESM build output - copy ESM build to dist/index.mjs ([ac866a0](https://github.com/enerBydev/nix-super-skill/commit/ac866a016b641cfd811c40d0caed527eb86ae2ab))
* fix linting issues - unused variables and import type fixes ([91ee571](https://github.com/enerBydev/nix-super-skill/commit/91ee571af9d4dd6fbaa69600e4f0cac0ac049f1a))
* fix Nix configuration in Release workflow - use sudo tee correctly ([aa3b58e](https://github.com/enerBydev/nix-super-skill/commit/aa3b58e490a8d1290b5d6a55bcdd1511074dc2d9))
* fix nix experimental-features flag format - use comma-separated nix-command,flakes instead of space-separated nix-command flakes ([d7e972c](https://github.com/enerBydev/nix-super-skill/commit/d7e972c76cbcf6b6081c1a3d49e5d0143f6b2c86))
* fix scheduled-updaters workflow to use ESM dynamic import instead of require ([50282d1](https://github.com/enerBydev/nix-super-skill/commit/50282d1159cc13cdea02dfe42f6491d71fd003cd))
* honor services in devenv generation ([c83f2a1](https://github.com/enerBydev/nix-super-skill/commit/c83f2a178ea60e6b6e4ea8127e22ffd3672f4d53))
* install Nix before CI release tests ([3aa485f](https://github.com/enerBydev/nix-super-skill/commit/3aa485ff7aa31e2dc1071e789f635e5031a62cc6))
* install Nix manually in Release workflow to ensure PATH persistence ([317110d](https://github.com/enerBydev/nix-super-skill/commit/317110d54b245f161bfee15007de0898d9af0ff8))
* keep Nix diagnostics compatible with older CLI versions ([6e77b83](https://github.com/enerBydev/nix-super-skill/commit/6e77b83ab9ccda36e63a8337a555e48b20478407))
* load configuration from YAML and environment ([c5560a9](https://github.com/enerBydev/nix-super-skill/commit/c5560a96d36041332ec81418d18d3905cc888612))
* make system-changing tool commands explicit ([8883f24](https://github.com/enerBydev/nix-super-skill/commit/8883f243071ba15fd7f1befdc88a218559c6f5e7))
* preserve Nix diagnostics in tool errors ([217fefa](https://github.com/enerBydev/nix-super-skill/commit/217fefa93a22a1bdc967f4067f3fee5fb73155f8))
* publish releases only from version tags ([00e9cfe](https://github.com/enerBydev/nix-super-skill/commit/00e9cfeae73708832e5893d491537043171984e9))
* register NixOS and Home Manager tools ([f637176](https://github.com/enerBydev/nix-super-skill/commit/f637176b14d00075de5df5760b068eaa962e9758))
* remove --extra-experimental-features flag - nix-command enabled by default in Nix 2.36+ ([0397daf](https://github.com/enerBydev/nix-super-skill/commit/0397daf87786230ed2998c4632a5a4587846d52c))
* rename benchmark files to .test.ts and run benchmarks without coverage in CI ([e0cef81](https://github.com/enerBydev/nix-super-skill/commit/e0cef8178bfeb594b5bb650f2ed43c6b87d97f03))
* report real component health and isolate failures ([dcc23a1](https://github.com/enerBydev/nix-super-skill/commit/dcc23a1d7f85b79c489ae89f580f73d5d35d9795))
* return JSON-RPC envelopes from internal MCP dispatcher ([ef8a8c3](https://github.com/enerBydev/nix-super-skill/commit/ef8a8c3cd202ce0fe95e9bbbddfd8187e8c88a36))
* secure REST defaults and health responses ([9b365fb](https://github.com/enerBydev/nix-super-skill/commit/9b365fb933e939bdd3fdaa004f5d6428710db27e))
* set NIX_CONFIG env var at job level for Release workflow ([73b8a4d](https://github.com/enerBydev/nix-super-skill/commit/73b8a4ddf551eac5ed39390c9078dbf92d89cf8c))
* set NIX_CONFIG env var for experimental features in Release workflow ([3bfe586](https://github.com/enerBydev/nix-super-skill/commit/3bfe58648e6ad10835efae144eaad7e193d06a1d))
* ship working ESM package and CLI ([858a111](https://github.com/enerBydev/nix-super-skill/commit/858a11164b31b8ba2b200e0e47be3497f38c79d8))
* start nix-daemon and verify nix installation in Release workflow ([5bdc877](https://github.com/enerBydev/nix-super-skill/commit/5bdc8772b84cb24f4e8d594ad6adaba7db3d9bd6))
* use --extra-experimental-features nix-command for all Nix commands ([208cebc](https://github.com/enerBydev/nix-super-skill/commit/208cebcd495cff61cc643f483fdea3bc2b7fc63f))
* use a publicly available embedding model ([f4316c9](https://github.com/enerBydev/nix-super-skill/commit/f4316c94b1b60b302ece5a633fe5510089053c12))
* use nix-command without flakes in flakes flag ([80c415b](https://github.com/enerBydev/nix-super-skill/commit/80c415b28ba961c1ce99b071ccb51c065e757c6c))
* use sudo for mkdir in Release workflow Nix configuration ([604de33](https://github.com/enerBydev/nix-super-skill/commit/604de333574b1885cfac4dec5fd3600a6b287405))
* use supported Nix diagnostics command ([9afc34a](https://github.com/enerBydev/nix-super-skill/commit/9afc34a86d1e0d7a78233d4280312516bc627a18))
* use the official NixOS wiki API endpoint ([396a9c0](https://github.com/enerBydev/nix-super-skill/commit/396a9c0475ced589409e510f9aaefdda547e7a62))
* validate and terminate text chunking ([3c0c898](https://github.com/enerBydev/nix-super-skill/commit/3c0c898da35e42a4f24645c90979d50bd366a131))
* validate vector embeddings and search limits ([9eab7c3](https://github.com/enerBydev/nix-super-skill/commit/9eab7c3ff14562576273418665d20ffc75c2421c))
* write Nix config BEFORE installing Nix in Release workflow ([f09ce27](https://github.com/enerBydev/nix-super-skill/commit/f09ce273ff95a933ef2330e990c6a093ebbb04a1))

### Initial Implementation Notes

#### Added

- **Core Foundation**: NixExecutor with sandbox and timeout support, NixIndexer for package/option indexing, VectorStore with cosine similarity search, GraphDB with Cypher query support, EmbeddingPipeline with nomic-embed-text-v1, KnowledgeGraph with hybrid RAG, PipelineEngine with YAML pipeline execution, HealthChecker with component checks, structured logging with pino, OpenTelemetry tracing, Prometheus metrics, file-based cache with TTL
- **Sub-skill: nix-core**: 6 tools (eval, build, run, search, option, doctor), 4 knowledge docs, 2 prompts
- **Sub-skill: nix-flakes**: 6 tools (init, show, check, update, lock, template), 3 knowledge docs, 3 templates (rust-app, python-pkg, nodejs-app)
- **Sub-skill: nix-devenv**: 5 tools (up, shell, generate, validate, export), 4 knowledge docs
- **Sub-skill: nix-knowledge**: 3 tools (query, graph, example)
- **Sub-skill: nix-pipeline**: 2 tools (run, list)
- **Sub-skill: nix-nixos**: 5 tools (rebuild, option, module.gen, hardware, test), 4 knowledge docs
- **Sub-skill: nix-home-manager**: 3 tools (switch, generate, news), 3 knowledge docs
- **Pipelines**: new-project, migrate-shell, debug-build, optimize-closure, ci-pipeline, update-flake, generate-module
- **Updaters**: scheduler (cron-based), nixpkgs-sync, docs-sync, wiki-sync, github-examples, embedding-rebuild
- **Integrations**: OpenCode tools namespace, Claude Code MCP + slash commands, Codex MCP, Generic MCP/REST API
- **Observability**: Alert rules, metrics endpoint
- **Tests**: 15 test files, 66 tests passing, unit + integration + E2E + benchmarks
- **CI/CD**: GitHub Actions workflow for test, build, lint, typecheck

#### Changed

- VectorStore: Switched from sqlite-vec to in-memory implementation for MVP compatibility with Node.js 24
- NixExecutor: Removed `--strict` flag from eval command for broader Nix version compatibility
- Scheduler: `runJobNow` now increments runCount and tracks lastRun/lastError

#### Fixed

- TypeScript strict mode compliance across all source files
- Scheduler runCount tracking in runJobNow method
- Health check status when Nix is unavailable (returns degraded instead of error)

### Earlier Draft Notes

#### Added

- Initial release of Nix Super Skill
- Project scaffolding with TypeScript, Node.js 20+, vitest, eslint
- GitHub repository at github.com/enerBydev/nix-super-skill
- MIT License
