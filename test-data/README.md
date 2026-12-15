# Excel Import Test Data

Separate test workbooks for trying **Manage → Import Excel** (`.xlsx` and `.xls`). These files live outside `src/` and `public/`, so they are never bundled into the production app or service worker cache.

| File | Format | What It Tests |
| --- | --- | --- |
| `students-sem4-history-clean.xlsx` | `.xlsx` | 25 clean rows with `Sl. No.`, `Roll No` (`MTC001`–`MTC025`), and `Student Name`. |
| `students-sem3-ba-general.xls` | `.xls` (BIFF8) | 20 clean rows with `Sl No`, `University Roll No` (leading zeros `002401`–`002420` preserved), and `Name of Student`. |
| `students-multi-sheet-validation-test.xlsx` | `.xlsx` | 3 sheets: **Pol Sci Sem V** (title banner above Row 4 headers, 12 valid rows), **Validation Errors** (3 valid + 5 error rows: duplicate, missing roll, missing name, `#N/A`, `#REF!`), and **Hidden Notes** (hidden sheet ignored by default). |
| `students-swapped-no-header.xlsx` | `.xlsx` | Headerless 8-row sheet with `Student Name` in Column A and `Roll No` in Column B to test automatic column swap detection. |
