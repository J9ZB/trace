# Helping with Trace

Bug reports, ideas and code are all welcome.

## Something is broken, or you have an idea

[Open an issue](https://github.com/J9ZB/trace/issues/new/choose). Say what you did and what happened. Please don't attach photos of
private people; a description of the file is enough.

## Changing the code

You need Windows, Python 3.12, Node 20 or newer and Git. `.\scripts\check-prereqs.ps1` shows what is missing.

```powershell
.\scripts\dev.ps1           # run Trace from the source, on http://localhost:5173
.\scripts\test.ps1          # tests and code checks
.\scripts\test.ps1 -E2E     # the same, and the browser tests
```

| Folder | What is in it |
| --- | --- |
| `backend/app` | Python: files, analysis, database |
| `frontend/src` | the screens, in React and TypeScript |
| `scripts` | run, test, build, and make the test files |
| `website` | traceosint.app |

For a bigger change, open an issue first so we can talk about it before you spend time on it.

## Rules

- The original of a file is never changed. Work on a copy and write what was done to the log.
- An estimate says that it is one, and shows how it was made.
- Trace does not collect accounts or posts automatically and does not recognise faces. Changes that add this are not accepted.
- Test files come from `scripts/make_fixtures.py`. Never add photos of real people.
- Every text on a screen exists in English and Arabic, and the layout works from right to left.
- By sending a change you agree that it is published under the [AGPL 3.0](LICENSE), like the rest of Trace.
