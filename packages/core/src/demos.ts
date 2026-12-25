import type { DocumentInput, TaskBrief } from "./types.js";

export interface DemoPreset {
  id: string;
  name: string;
  description: string;
  provenance: string;
  documents: DocumentInput[];
  brief: TaskBrief;
  driftedDraft: string;
  faithfulDraft: string;
  substanceDropCandidate: string;
}

/**
 * Clean, 100% freshly authored synthetic demo corpus (no private user data).
 * Demonstrates two-document forensic profiling and the complete motivation-letter rewrite loop.
 */
export const SYNTHETIC_TWO_DOC_DEMO: DemoPreset = {
  id: "synthetic-systems-2doc",
  name: "Two-Doc Technical Voice + Motivation Letter (Synthetic)",
  description:
    "Two distinct synthetic essays by a fictional systems engineer (a concise design note and a slightly looser conference reflection), paired with a full motivation-letter blueprint and paste-back audit loop.",
  provenance: "Synthetic prose authored specifically for Prosegrain public demonstrations.",
  documents: [
    {
      id: "syn-doc-1",
      title: "Log Compaction Design Note.md",
      format: "md",
      genre: "technical design note",
      purpose: "Explain a write-amplification fix for an embedded storage engine",
      text: `Most storage bugs hide in the boring parts. We spent three weeks profiling our B-tree cache, convinced that page eviction caused the tail spikes. It did not. The culprit sat inside the background log compactor—a 200-line loop nobody had touched since the initial prototype.

Every time a segment crossed 64 megabytes, the compactor froze foreground appends while rewriting live keys into a fresh file. On synthetic benchmarks with uniform inserts, that pause stayed under nine milliseconds. Under real bursty workloads, write amplification jumped to 4.2x and p99 latency climbed past 180 milliseconds. The trace made the mechanism obvious once we stopped guessing.

Our fix broke compaction into bounded 4-megabyte slices. Between slices, the writer yields its lock so incoming batches flush straight to the active tail. That single constraint cut worst-case stalls by 78% without adding a second compaction thread. Simpler concurrency meant fewer lock-ordering hazards—and far easier failure recovery after a sudden power cut.

We also tightened our benchmark harness before declaring victory. Earlier runs averaged throughput over sixty-second windows, which hid short stalls completely. Switching to one-second histogram buckets exposed every remaining hiccup immediately. If a measurement averages away the failure mode, the chart only flatters the author.

One open trade-off remains. Slicing introduces a brief 6% drop in peak sequential throughput when the disk is already saturated. For interactive clients, trading six percent of bulk bandwidth to keep p99 under forty milliseconds is an easy bargain. Still, batch ingestion jobs may want a configurable slice ceiling later.

In short, the redesign worked because we shrunk the unit of work instead of inventing a clever scheduler. Small, deterministic steps fail loudly and recover cleanly. That lesson applies to almost every stateful service I have built.`,
    },
    {
      id: "syn-doc-2",
      title: "Reproducibility Field Notes.txt",
      format: "txt",
      genre: "analytical essay",
      purpose: "Reflect on why systems papers struggle to reproduce across hardware",
      text: `Reading a systems paper in isolation feels reassuring. The plots slope smoothly upward, the error bars sit tight against the trend line, and every baseline loses by a tidy margin. Then you clone the repository on a four-core laptop and nothing matches.

Half the gap comes from undocumented environmental assumptions. Scripts pin huge-page flags, assume a warm filesystem cache, or silently download a newer compiler that vectorizes the inner loop differently. None of those choices are malicious—authors simply run experiments on the cluster in front of them and move on to the next deadline. Yet an unstated kernel flag can flip a 12% speedup into a regression.

During last autumn's artifact evaluation, I audited six storage submissions across two machines. Four built on the first try; only two reproduced their headline latency claim within fifteen percent. The difference was rarely algorithmic brilliance. It came down to boring discipline: pinned lockfiles, explicit warm-up phases, and raw CSV dumps checked into the artifact bundle.

When researchers publish raw per-trial numbers alongside summary figures, skeptics can separate genuine hardware scaling from lucky variance. Even a negative result becomes useful when the methodology is transparent. A plot showing where an index stops scaling teaches readers far more than a cherry-picked sweet spot.

There is a human incentive problem here, too. Reviewers reward dramatic speedups, not careful ablation tables or honest boundary conditions. Until we treat reproducible measurement as a primary contribution rather than an appendix chore, lab folklore will keep outrunning published code.

My own checklist now fits on one screen: pin the toolchain, log hardware specs next to every run, report medians alongside tails, and keep a clean-clone script that fails fast when inputs drift. It takes an extra afternoon. It saves months of confusion for everyone who follows.`,
    },
  ],
  brief: {
    title: "Open Systems Fellowship Motivation Letter",
    goalType: "motivation-letter",
    task: "Write a concise motivation letter applying for the 2027 Open Distributed Systems Fellowship (Lab Track).",
    audience: "Faculty and staff engineers reviewing technical fellowship applications",
    intendedEffect: "Demonstrate rigorous systems measurement habits, concrete engineering impact, and specific fit with the fellowship's verifiable storage track",
    format: "Motivation letter (4–5 paragraphs)",
    targetWordRange: [200, 380],
    requiredFacts: [
      {
        id: "fact-compactor",
        label: "Sliced log compactor reduced p99 stalls by 78%",
        mustInclude: ["78%", "p99"],
        category: "metric",
      },
      {
        id: "fact-write-amp",
        label: "Diagnosed 4.2x write amplification on 64 MB segments",
        mustInclude: ["4.2x", "64"],
        category: "accomplishment",
      },
      {
        id: "fact-artifact-audit",
        label: "Audited 6 storage artifacts across two machines",
        mustInclude: ["six", "two"],
        category: "accomplishment",
      },
      {
        id: "fact-tradeoff",
        label: "Acknowledged 6% sequential throughput trade-off",
        mustInclude: ["6%"],
        category: "qualifier",
      },
      {
        id: "fact-program-fit",
        label: "Explicit fit with the Open Distributed Systems Fellowship verifiable storage track",
        mustInclude: ["Open Distributed Systems Fellowship", "verifiable storage"],
        category: "fit",
      },
    ],
    claimsToAvoid: ["passionate since childhood", "world-class expert", "guaranteed breakthrough"],
    targetRegister: "Direct, evidence-led analytical prose (matching observed concise-to-balanced band)",
  },
  driftedDraft: `In today's world of ever-evolving cloud infrastructure, I am writing to embark on a journey with the Open Distributed Systems Fellowship and its verifiable storage track, which plays a crucial role in shaping reliable software. It is worth noting that my multifaceted background in embedded storage engineering serves as a testament to my deep commitment to building intricate, high-performing systems that seamlessly bridge theory and practical deployment.

Furthermore, it is important to note that during my recent work on an embedded storage engine, I delved into a pivotal bottleneck where 64 megabyte segment rewrites caused 4.2x write amplification and severe p99 latency spikes, and consequently I leveraged bounded slicing to reduce those p99 stalls by 78% while transparently managing a modest 6% sequential throughput trade-off. Moreover, this intricate endeavor underscored how paramount rigorous profiling is when navigating the complex realm of stateful concurrency and deterministic crash recovery.

Additionally, beyond individual implementation milestones, I subsequently audited six published storage artifacts across two distinct hardware environments in order to shed light on reproducibility gaps and foster transparent benchmarking standards across the broader research paradigm. Nevertheless, it is worth noting that my careful evaluation of raw per-trial histograms paved the way for a disciplined engineering methodology that directly aligns with the cornerstone mission of your lab.

In conclusion, joining the Open Distributed Systems Fellowship and contributing to its verifiable storage track would allow me to leverage my empirical rigor, foster meaningful synergy with faculty mentors, and further underscore the pivotal importance of reproducible systems measurement.`,
  faithfulDraft: `I am applying to the Open Distributed Systems Fellowship to join the verifiable storage track. Most storage failures hide in unglamorous maintenance loops rather than headline algorithms, and I want to spend the fellowship building storage components whose latency bounds and recovery invariants can be verified directly from reproducible traces.

Last year, I traced a severe tail-latency regression inside an embedded storage engine. Whenever a 64 megabyte segment compacted, foreground appends stalled; write amplification hit 4.2x and p99 latency climbed sharply. Breaking compaction into bounded slices cut worst-case p99 stalls by 78% without introducing a second background thread. That fix carried a clear trade-off—a 6% dip in peak sequential throughput under disk saturation—which I documented beside one-second latency histograms rather than hiding inside sixty-second averages.

I apply the same skepticism when reading published results. During a recent artifact review, I audited six storage submissions across two machines and found that undocumented kernel flags and unpinned toolchains explained most reproduction failures. Shipping clean-clone scripts and per-trial distributions mattered more than clever tuning.

The Open Distributed Systems Fellowship stands out because its verifiable storage track treats reproducible measurement as core engineering rather than an afterthought. I would bring tested experience in storage-engine profiling, failure-recovery discipline, and transparent benchmarking to the group's ongoing evaluation harness.`,
  substanceDropCandidate: `I am applying to the Open Distributed Systems Fellowship to join the verifiable storage track. Most storage bugs hide in dull background loops—not headline algorithms—and I want to spend the fellowship building clean, verifiable storage tools.

Last year, I tracked down a stubborn tail-latency bug in a small storage engine. Rewriting full segments froze foreground writes under load. Breaking compaction into smaller slices smoothed latency without adding extra threads, and I logged the remaining throughput trade-off honestly instead of averaging it away.

I bring the same habit to reading papers. Reviewing published artifacts showed me that pinned toolchains and raw histograms matter far more than flashy tuning.

The Open Distributed Systems Fellowship fits my work because its verifiable storage track treats reproducible measurement as primary engineering. I would contribute steady profiling discipline and clean benchmarks to the lab.`,
};

/**
 * Properly attributed public-domain literary contrast demo (Austen vs Dickens).
 * Excerpts are short public-domain passages from Project Gutenberg editions (headers stripped).
 */
export const PUBLIC_DOMAIN_LITERARY_DEMO: DemoPreset = {
  id: "literary-austen-pd",
  name: "Literary Contrast — Jane Austen vs. Charles Dickens (Public Domain)",
  description:
    "Public-domain prose comparison using short excerpts from Jane Austen's Pride and Prejudice and Emma as the two-document baseline, contrasted against a Dickensian draft and an Austen-aligned draft.",
  provenance:
    "Public domain excerpts: Jane Austen, Pride and Prejudice (1813) & Emma (1815); Charles Dickens, Great Expectations (1861).",
  documents: [
    {
      id: "pd-austen-1",
      title: "Pride and Prejudice — Excerpt (Austen, 1813)",
      format: "txt",
      genre: "19th-century novel",
      purpose: "Public-domain literary baseline work 1",
      text: `It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife. However little known the feelings or views of such a man may be on his first entering a neighbourhood, this truth is so well fixed in the minds of the surrounding families, that he is considered the rightful property of some one or other of their daughters.

Mr. Bennet was so odd a mixture of quick parts, sarcastic humour, reserve, and caprice, that the experience of three-and-twenty years had been insufficient to make his wife understand his character. Her mind was less difficult to develop. She was a woman of mean understanding, little information, and uncertain temper. When she was discontented, she fancied herself nervous. The business of her life was to get her daughters married; its solace was visiting and news.

Elizabeth had been obliged, by the scarcity of gentlemen, to sit down for two dances; and during part of that time, Mr. Darcy had been standing near enough for her to hear a conversation between him and Mr. Bingley, who came from the dance for a few minutes, to press his friend to join it. She could easily see that he had no conversation, no style, no taste, no beauty. Mrs. Hurst thought the same, and added that she had nothing, in short, to recommend her, but being an excellent walker.`,
    },
    {
      id: "pd-austen-2",
      title: "Emma — Excerpt (Austen, 1815)",
      format: "txt",
      genre: "19th-century novel",
      purpose: "Public-domain literary baseline work 2",
      text: `Emma Woodhouse, handsome, clever, and rich, with a comfortable home and happy disposition, seemed to unite some of the best blessings of existence; and had lived nearly twenty-one years in the world with very little to distress or vex her. She was the youngest of the two daughters of a most affectionate, indulgent father; and had, in consequence of her sister's marriage, been mistress of his house from a very early period.

The real evils, indeed, of Emma's situation were the power of having rather too much her own way, and a disposition to think a little too well of herself; these were the disadvantages which threatened alloy to her many enjoyments. The danger, however, was at present so unperceived, that they did not by any means rank as misfortunes with her.

Sorrow came—a gentle sorrow—but not at all in the shape of any disagreeable consciousness. Miss Taylor married. It was Miss Taylor's loss which first brought grief. It was on the wedding-day of this beloved friend that Emma first sat in mournful thought of any continuance. The wedding over, and the bride-people gone, her father and herself were left to dine together, with no prospect of a third to cheer a long evening.`,
    },
  ],
  brief: {
    title: "Social Observation Passage (Public-Domain Comparison)",
    goalType: "essay",
    task: "Compare a same-author Austen passage against a different-author Dickens passage on style alignment.",
    audience: "Computational stylometry learners inspecting cross-author separation",
    intendedEffect: "Illustrate transparent feature drift across function words, punctuation, and sentence cadence",
    format: "Short literary passage",
    targetWordRange: [120, 260],
    requiredFacts: [
      {
        id: "lit-setting",
        label: "Includes character reflection on circumstance",
        mustInclude: ["character"],
        category: "constraint",
      },
    ],
    claimsToAvoid: [],
    targetRegister: "19th-century literary prose",
  },
  driftedDraft: `Ours was the marsh country, down by the river, within, as the river wound, twenty miles of the sea. My first most vivid and broad impression of the identity of things seems to me to have been gained on a memorable raw afternoon towards evening. At such a time I found out for certain that this bleak place overgrown with nettles was the churchyard; and that the dark flat wilderness beyond the churchyard, intersected with dikes and mounds and gates, with scattered cattle feeding on it, was the marshes; and that the low leaden line beyond was the river; and that the distant savage lair from which the wind was rushing was the sea; and that the small bundle of shivers growing afraid of it all and beginning to cry, was Pip. The character of the place pressed coldly upon every thought.`,
  faithfulDraft: `Elinor, this eldest daughter, whose advice was so effectual, possessed a strength of understanding, and coolness of judgment, which qualified her, though only nineteen, to be the counsellor of her mother, and enabled her frequently to counteract, to the advantage of them all, that eagerness of mind in Mrs. Dashwood which must generally have led to imprudence. She had an excellent heart; her disposition was affectionate, and her feelings were strong; but she knew how to govern them: it was a knowledge which her mother had yet to learn; and which one of her sisters had resolved never to be taught. Marianne's abilities were, in many respects, quite equal to Elinor's, yet her character was sensible and clever, eager in every thing, and unwilling to be guided by moderation.`,
  substanceDropCandidate: `She possessed a cool judgment and steady manners, though her sister preferred stronger feelings and quicker speech in every conversation.`,
};

export const DEMO_PRESETS: readonly DemoPreset[] = [
  SYNTHETIC_TWO_DOC_DEMO,
  PUBLIC_DOMAIN_LITERARY_DEMO,
];
