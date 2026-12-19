export default {
  'json-formatter': {
    updated: '2026-12-19',
    title: 'JSON Formatter and Minifier – Keep Large Integers | FellowEra',
    description: 'Pretty-print JSON with spaces or tabs, or minify it for a single line. Preview the result and copy or download it with long numbers intact.',
    sections: [
      {
        heading: 'Pretty-print a one-line API response without rounding its IDs',
        paragraphs: ['A compact API response can hide where one object ends and the next begins. Indent it while you check the fields, then switch back to a compact version for a request body.'],
        steps: [
          'Paste one complete JSON value into the box to format it immediately, or choose a JSON file.',
          'Compare Original text with Formatted result to see how the fields nest.',
          'Under Indentation, choose two spaces, four spaces or a tab.',
          'Select JSON · Compact if you need the data on one line.',
          'Choose Copy for the clipboard or Download JSON for a separate file.',
        ],
      },
      {
        heading: 'What changes when you indent a 16-digit reference?',
        paragraphs: [
          'Try the compact line below with two-space indentation. The formatter puts each field on its own line. The reference still ends in 993, the measurement keeps its exponent and the two spaces between North and Pier stay inside the name.',
        ],
        example: '{"ref":9007199254740993,"name":"North  Pier","depth":1.20e-3}',
        comparison: {
          caption: 'Checks after formatting and minifying the same response',
          columns: ['Field', 'What to look for'],
          rows: [
            ['ref', '9007199254740993. A parser that rounds to the nearest binary64 value can change the final digit to 2.'],
            ['name', 'North and Pier still have two spaces between them. Only the surrounding JSON spacing changes.'],
            ['depth', 'The original spelling 1.20e-3 survives, including the zero and the exponent.'],
          ],
        },
      },
      {
        heading: 'Check the duplicate-key warning before copying',
        paragraphs: [
          'Paste the object below. Two status fields disagree. The reader flags the repeated key and the formatted object keeps the final value, sent. Check the source system before discarding held. If these are successive events, store them as two array entries to keep their order.',
        ],
        example: '{"status":"held","status":"sent"}',
      },
      {
        heading: 'Choosing a layout for review',
        paragraphs: [
          'Two spaces leave room for long values in deeply nested objects. Four spaces make short levels easier to distinguish. To focus on one section, fold a neighbouring object or array using the control beside its line number. Copy still includes the folded content.',
        ],
      },
      {
        heading: 'Preview and file limits',
        paragraphs: ['A plain JSON file can be up to 48 MiB. Each pane previews the first 64 KiB of its text, so the indented side may show fewer fields. Use Copy or Download JSON to take the complete generated result.'],
      },
    ],
    faq: [
      ['Does minifying JSON remove spaces inside a string?', 'Spaces, tabs and line breaks that form part of a string value survive formatting. Compact mode removes spacing around punctuation between values. A string containing a line break uses an escape sequence so the compact JSON can fit on one line.'],
      ['Why does my compact file end with a line break?', 'The formatter adds a final newline after the complete JSON value. That newline is valid whitespace in JSON. A terminal can therefore put its next prompt on a fresh line. The newline does not add an empty element to an array.'],
      ['Can formatting fix a trailing comma?', 'A trailing comma makes the input invalid. Check the character immediately before the closing bracket or brace. If a repair is offered, review the suggestion and open the revised copy before formatting. A comma between two values should stay in place.'],
      ['Will the output match my original file byte for byte?', 'Formatting writes a fresh representation of the parsed data. Indentation, line endings and the spelling of escaped characters can change. If you need the exact bytes for a checksum or signature, keep the original file and use the formatted copy for reading.'],
      ['What if an object contains the same key twice?', 'When repeated keys have conflicting values, the reader uses the last value. Formatting can therefore hide an earlier entry. Check the source before sharing the result. If both values matter, consider giving them distinct names or storing them in an array.'],
    ],
    related: ['json-validator', 'json-viewer', 'json-diff'],
  },
  'json-viewer': {
    updated: '2026-12-19',
    title: 'JSON Viewer Online – Explore, Search and Export Data | FellowEra',
    description: 'Explore a JSON tree, search keys and values, copy exact field paths and filter nested arrays. Export selected records to CSV, Excel or JSONL.',
    sections: [
      {
        heading: 'Which parcel is on hold? Trace a nested JSON field',
        paragraphs: ['An order can be open while one parcel has shipped and another is on hold. Search the tree locally in your browser. Each matching value has its own path, even when all three keys are named status.'],
        steps: [
          'Choose a JSON file or paste the parcel example below into the JSON box.',
          'Search for a key such as status and select a match.',
          'Read the field type and the full path in Selected content.',
          'Choose Copy selected path to keep a reference to that location.',
          'Use Jump to a field and paste the copied path to return to the same value.',
        ],
      },
      {
        heading: 'Example with two parcels',
        paragraphs: [
          'The order is open, but one parcel has already left. Enter $.parcels[1].status in Jump to a field to find the parcel on hold. Arrays start at zero, so index 1 means the second parcel. The copied JSON Pointer for that field is /parcels/1/status.',
        ],
        example: '{\n  "status": "open",\n  "parcels": [\n    {"ref": "A", "status": "sent"},\n    {"ref": "B", "status": "held"}\n  ]\n}',
      },
      {
        heading: 'Export just the records you need',
        paragraphs: [
          'Select parcels and choose Filter this array. Filter the status field for held and apply the filters. In Download another format, choose Current results, then CSV or Excel. Enter ref and status on separate lines under Columns and choose Create download. The table should contain one parcel, B.',
        ],
      },
      {
        heading: 'Copy a path when a key contains a slash',
        paragraphs: [
          'Try this separate object. Select 0.2, then choose Copy selected path. Paste /tax~1rate/~0net into Jump to a field. The first escape, ~1, stands for the slash inside the key. The second, ~0, stands for the literal tilde. Splitting the name at every slash would lead to a different branch.',
        ],
        example: '{"tax/rate":{"~net":0.2}}',
      },
      {
        heading: 'Working with large files',
        paragraphs: ['The standard JSON reader accepts files up to 48 MiB. If a larger file consists of one array, you may be offered a conversion to JSONL. Each element then becomes a record you can inspect separately.'],
      },
    ],
    faq: [
      ['Why does my copied path look different?', 'The viewer shows a readable path using dots and brackets. Copy selected path uses JSON Pointer for individual fields. Both forms work in Jump to a field. A pointer identifies a position, so check the record reference again if the array has been reordered.'],
      ['How do I find a key that contains a full stop?', 'Use brackets and double quotes to keep the name together. For a top-level key called delivery.date, enter $["delivery.date"] or /delivery.date. If you type delivery.date without the brackets, the viewer looks for a field called date inside a separate object called delivery.'],
      ['Can I edit one value without replacing the whole object?', 'Select the field and choose Edit. Check the value type before you apply the edit, particularly for codes that contain only digits. Use Download copy to save the revised document. Open the copy and follow the same path to verify the change.'],
      ['Which export keeps the order and all its parcels?', 'Choose Entire file and a JSON format to retain the surrounding order object. Current results exports just the matching records. If a receiving service expects one parcel per line, choose JSONL for the filtered records and check the first line before sending.'],
      ['Can I open a file with one JSON object on each line?', 'Use the JSONL viewer for that layout. It treats each line as a separate record. Several complete objects written one after another are different from a single JSON document, even if every object is valid when you open it separately.'],
    ],
    related: ['jsonl-viewer', 'json-formatter', 'json-validator', 'json-diff'],
  },
  'json-validator': {
    updated: '2026-12-19',
    title: 'JSON Validator – Check Syntax and JSON Schema Online | FellowEra',
    description: 'Check JSON syntax, review a suggested repair and validate data against your JSON Schema. Follow error paths to missing fields or incorrect types.',
    sections: [
      {
        heading: 'Why a booking can pass JSON syntax checks and fail validation',
        paragraphs: ['A document can be valid JSON and still fail an API request. Check whether the text can be read first, then check whether its values meet the rules the API expects.'],
        steps: [
          'Choose the data file or paste the JSON you want to test.',
          'If parsing stops, inspect the reported position and the characters just before it.',
          'When a repair is available, review the changes before choosing Open revised copy.',
          'Once the syntax check passes, paste your rules into the JSON Schema box.',
          'Choose Validate selection and use Locate beside an issue to inspect the affected data.',
        ],
      },
      {
        heading: 'Example of valid JSON with a type error',
        paragraphs: [
          'Paste {"seats":"4"} as the data, then use the schema below. The quotes turn 4 into a string, so the check reports a type issue at $.seats. Try {"seats":4} to pass the check. A value of 0 would fail the minimum rule.',
        ],
        example: '{\n  "type": "object",\n  "required": ["seats"],\n  "properties": {\n    "seats": {"type": "integer", "minimum": 1}\n  }\n}',
        comparison: {
          caption: 'Four booking requests checked against the same schema',
          columns: ['JSON input', 'Result and next step'],
          rows: [
            ['{"seats":"4"}', 'Type error. Send the number 4 without quotes.'],
            ['{"seats":0}', 'Below the minimum. Confirm how many seats the customer needs.'],
            ['{}', 'Missing property. Add seats to the booking object.'],
            ['{"seats":4}', 'Passes. The value is an integer greater than zero.'],
          ],
        },
      },
      {
        heading: 'Read the location before editing',
        paragraphs: [
          'A syntax error can point to the next field because that is where the parser expected a comma. A schema issue points into the parsed data. If a required field is missing, inspect the parent object because there is no value to select yet.',
        ],
      },
      {
        heading: 'Choose the schema version used by your API',
        paragraphs: ['FellowEra reads JSON Schema Draft 4, Draft 7, 2019-09 and 2020-12. Keep the $schema declaration from the API documentation. Without one, the validator uses 2020-12. Use references within the supplied schema. The validator cannot fetch an external definition or resolve Draft 2020-12 $dynamicRef. The issue list shows up to 1,000 entries, so check the total and run validation again after fixing repeated errors.'],
      },
    ],
    faq: [
      ['Can I check JSON without a schema?', 'Yes. The syntax result appears as soon as the reader can parse the document. You can close the panel at that point. A schema is useful when you also know which fields must be present or which types and ranges are acceptable.'],
      ['Why does a trailing comma cause an error?', 'A comma tells the parser to expect another member or array item. If a closing brace or bracket follows immediately, remove the final comma. Keep commas that separate entries. Also check that property names and string values use double quotes.'],
      ['What should I do with NaN or Infinity?', 'JSON has no numeric spelling for these values. During repair, you can choose null or a string. Pick the representation the receiving application understands. A string keeps the label, while null can represent an unavailable reading if your schema allows it.'],
      ['How do I test just one part of the document?', 'Close the panel, select the object or array you want to test and choose Check against a schema. Paste rules describing that selection. For example, a schema for a single booking expects an object even if the entire file contains an array of bookings.'],
      ['Why did an unexpected field pass validation?', 'Listing known fields under properties leaves room for additional fields by default. To reject unknown names in a simple object schema, set additionalProperties to false alongside properties. Apply that rule separately to nested objects where you also want to restrict names.'],
    ],
    related: ['json-schema-generator', 'json-formatter', 'json-viewer', 'json-diff'],
  },
  'json-diff': {
    updated: '2026-12-19',
    title: 'JSON Diff Online – Compare Files and Array Records | FellowEra',
    description: 'Compare two JSON files by structure. Match array records by id, key or name and see which values changed, moved, appeared or disappeared.',
    sections: [
      {
        heading: 'How to read a JSON diff',
        paragraphs: ['Open the older version first so that Added and Removed describe the changes in the direction you expect. The result table places the original values on the left.'],
        steps: [
          'Open or paste the original JSON document.',
          'In Compare differences, choose a JSON file to compare or paste the second version and select Compare.',
          'Choose Changed to isolate edits to existing values.',
          'Check Added, Removed and any Reordered results to see what else changed.',
          'Follow a linked path to inspect the original field in context.',
        ],
      },
      {
        heading: 'Example of a move and a price change',
        paragraphs: [
          'Use the first line as the original document and the second as the comparison. Automatic matching pairs the records by id. The table reports one change and one reorder. Item A has moved from index 0 to index 1 and its price has risen from 8 to 9.',
        ],
        example: '[{"id":"A","price":8},{"id":"B","price":5}]\n[{"id":"B","price":5},{"id":"A","price":9}]',
      },
      {
        heading: 'Compare records or positions',
        paragraphs: [
          'The automatic setting looks for a usable field in the order id, key, name. Each record needs a value for the same field, unique within its own array. For a ranked list, choose Array position under Align by to compare first place with first place regardless of identity.',
          'Without a unique field, unchanged values help line up the two lists. Comparing [1,2,3] with [0,1,2,3] shows one addition at index 0. If two items trade places, Reordered shows an example with its old and new paths. Select the old path to inspect the original item.',
        ],
      },
      {
        heading: 'Comparison limits',
        paragraphs: ['Choose a UTF-8 comparison file up to 48 MiB. If either side of an array comparison exceeds 50,000 records, that array uses positions. Smaller arrays elsewhere in the same document can still match by key.'],
      },
    ],
    faq: [
      ['Will changing indentation or key order create differences?', 'You can compare a compact file with a formatted copy. The comparison ignores whitespace around JSON punctuation and the order of fields in objects. A space inside a string is data, so adding a trailing space to a name still counts as a change.'],
      ['What happens if two records share an ID?', 'A repeated id rules out that field for matching the array. The comparison can still use a unique key or name. Otherwise it matches equal values, then compares remaining items between matches. If several copies are identical, the data alone cannot tell you which copy moved.'],
      ['Does 1.0 compare equal to 1?', 'Yes. Both spellings represent the same numeric value. A quoted "1" is a string and differs from either number. That distinction also matters for record matching, so check that both exports use the same type for their identifiers before comparing records.'],
      ['Why does the result say the values match despite a duplicate key?', 'If an object repeats a key with conflicting values, the comparison uses the last value. Review the warning for each affected document. It identifies the first conflict so you can check whether an earlier value was accidentally overwritten in the source.'],
      ['Can I jump to a newly added field?', 'An addition has no corresponding location in the original document. Read its path and new value in the comparison table. To inspect its neighbours, open the newer file in the JSON viewer and use Jump to a field with that path.'],
    ],
    related: ['json-viewer', 'json-validator', 'json-formatter'],
  },
  'json-schema-generator': {
    updated: '2026-12-16',
    title: 'JSON Schema Generator – Infer Rules from Example JSON | FellowEra',
    description: 'Generate a draft JSON Schema from sample data. Review inferred types, required fields and date formats, then copy the schema for validation.',
    sections: [
      {
        heading: 'How to use the JSON Schema generator',
        paragraphs: ['Choose examples that show the variations you expect to receive. A single fully completed form can make every answer look compulsory. A few records with different optional fields give you a more useful starting point.'],
        steps: [
          'Open a sample JSON file, paste your example or choose Try an example.',
          'Select Generate from this example to fill the JSON Schema box.',
          'Review the top-level type, then inspect properties and required inside each object.',
          'Edit any rules that are too narrow or too broad and choose Copy schema.',
          'Test the copied rules in the JSON validator using a different example.',
        ],
      },
      {
        heading: 'Example with optional collection dates',
        paragraphs: [
          'Paste these two reservations together. The draft describes an array whose items are objects. Both objects contain ref and copies, so both names appear in required. Only the first object includes collection. The generator suggests a date format for that string and leaves the field optional.',
        ],
        example: '[\n  {"ref":"R7","copies":2,"collection":"2026-06-15"},\n  {"ref":"R8","copies":1}\n]',
      },
      {
        heading: 'Turn observations into rules',
        paragraphs: [
          'The sample shows whole numbers, so copies gets the integer type. If every reservation needs at least one copy, add a minimum of 1 to that property. Test zero as well as one. Seeing two positive quantities alone cannot establish the smallest permitted value.',
        ],
      },
      {
        heading: 'Limits of inference',
        paragraphs: ['The draft targets JSON Schema 2020-12. The generator considers up to 80 distinct property names per inferred object shape and limits how deeply it follows nested values. Check wide objects for omissions. An empty schema written as {} allows any value.'],
      },
    ],
    faq: [
      ['How can I generate a schema for one record?', 'Select a single reservation in the reader, reopen Generate JSON Schema and generate from that selection. Alternatively, paste a single object at the start. A sample enclosed in square brackets leads to an array schema, even when it contains only one item.'],
      ['Is a missing field the same as a null value?', 'A field with value null is present. If every object includes collection, it can be required even when one value is null. To permit both omission and null, check the required list and the allowed types for that property separately.'],
      ['Why did a field get more than one type?', 'When samples mix strings and numbers, the draft can allow both. Check the source before accepting that rule. A reference such as "007" may need to remain a string everywhere, even when another system sends the same reference as a number.'],
      ['Can the generator recognise an email address?', 'It can suggest email, date, date-time and URI formats when the observed strings fit. Review those suggestions against the purpose of each field. A name that happens to look like a date today might allow ordinary words in future records.'],
      ['What should I test before sharing the schema?', 'Try a valid reservation without its optional date, then remove a required reference and check that validation fails. Test a wrong type and a boundary value too. Save the reviewed schema separately before generating another draft, as generation replaces the text in the box.'],
    ],
    related: ['json-validator', 'json-viewer', 'json-formatter'],
  },
};
