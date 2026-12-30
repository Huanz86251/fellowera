"""Check international contact exports using libphonenumber examples and Calamine."""

import csv
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import phonenumbers
from python_calamine import CalamineWorkbook

# Use common contact headings from the 30 interface locales. File language need
# not match the browser. Each heading gets the same corpus of example numbers.
headings = [
    "Phone number", "电话号码", "電話號碼", "Numéro de téléphone", "Número de teléfono", "Celular",
    "Telemóvel", "Número de telefone", "Số điện thoại", "Numero ng telepono", "Nombor telefon",
    "رقم الهاتف", "Telefonnummer", "Numero di telefono", "電話番号", "전화번호", "फ़ोन नंबर",
    "Nomor telepon", "Номер телефона", "เบอร์โทรศัพท์", "Telefon numarası", "Telefoonnummer",
    "Numer telefonu", "Номер телефону", "ফোন নম্বর", "شماره تلفن", "فون نمبر", "מספר טלפון",
    "Nambari ya simu", "தொலைபேசி எண்",
]
rows = [headings + ["Calls", "Phone bill"]]
for region in sorted(phonenumbers.SUPPORTED_REGIONS):
    example = phonenumbers.example_number(region)
    if example is not None:
        phone = phonenumbers.format_number(example, phonenumbers.PhoneNumberFormat.E164)
        rows.append([phone] * len(headings) + [len(rows), 12.5])
assert len(rows) > 230

with TemporaryDirectory() as folder:
    path = Path(folder) / "contacts.csv"
    with path.open("w", encoding="utf-8", newline="") as output:
        csv.writer(output).writerows(rows)
    subprocess.run(["node", Path(__file__).with_suffix(".mjs"), path], check=True, timeout=30)
    with CalamineWorkbook.from_path(str(path.with_suffix(".xlsx"))) as book:
        actual = book.get_sheet_by_index(0).to_python()
    assert actual[0] == rows[0]
    changed = [label for col, label in enumerate(rows[0])
               if any(row[col] != expected[col] for row, expected in zip(actual, rows, strict=True))]
    assert not changed, f"Changed text or numeric type in {len(changed)} columns: {changed}"
    print(f"Calamine verified {len(rows) - 1} libphonenumber examples under {len(headings)} phone headings.")
