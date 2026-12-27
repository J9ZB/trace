# How good is the country finder?

A simulation, so everybody can repeat it: `cd frontend`, then `$env:TRACE_STUDY=1; npx vitest run odds.study`.

**How it works.** A country is drawn at random (places with more people more often). The computer then "sees" some clues
from it: a language on a sign, a socket, the side of the road and so on. Some clues are wrong on purpose, 1.5 times as
often as the finder itself expects. Half of the wrong clues are marked *Maybe*, the other half *Sure*. The finder then has
to name the country. 4,000 rounds were drawn for each number of clues.

| Clues | Right country first | Among the first 3 | Ruled out by mistake |
|---|---|---|---|
| 1 | 30 % | 40 % | 1.5 % |
| 2 | 50 % | 60 % | 2.5 % |
| 3 | 67 % | 75 % | 3.3 % |
| 4 | 74 % | 81 % | 3.9 % |
| 5 | 82 % | 87 % | 5.7 % |
| 6 | 86 % | 89 % | 6.5 % |
| 8 | 88 % | 89 % | 9.2 % |

**Is "70 %" really 70 %?** For this the first country's percentage is compared with how often it was right.

| Trace said about | It was right |
|---|---|
| 8 % | 16 % |
| 28 % | 30 % |
| 50 % | 52 % |
| 71 % | 69 % |
| 88 % | 85 % |
| 99.8 % | 97 % |

**What this shows**

- The percentages are honest up to about 90 %. Above that they are slightly too sure: "over 99 %" means about 97 %.
- More clues help, but every extra *Sure* clue is one more chance to rule out the right country. That is why doubtful
  clues belong on *Maybe*, and why the page names the clue to doubt when no country fits.

**What this does not show.** The countries and clues are drawn from the same tables that the finder uses. Real pictures
are harder: a wrong table entry, a tourist area or an old photo is not in the simulation. The numbers are an upper limit,
not a promise. This is how one mistake stayed hidden: French and German together first gave Germany, because many Germans
learn French at school. The simulation could not see it. Such languages now hardly count, and pairs of languages have
their own test. The rates of mistakes are assumptions, not measured on real pictures.

Sources of the tables: Unicode CLDR (languages, currencies), Wikidata (facts), Wikipedia (road signs, plates), Natural
Earth (map).
