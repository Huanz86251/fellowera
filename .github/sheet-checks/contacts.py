"""Check contact and catalog identifiers in typed XLSX exports with Calamine."""

import csv
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import phonenumbers
from python_calamine import CalamineWorkbook


def check_export(rows):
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
check_export(rows)
print(f"Calamine verified {len(rows) - 1} libphonenumber examples under {len(headings)} phone headings.")

# Checksum-valid, all-digit identifiers. A leading zero or an X check digit
# would keep a whole column as text even if the heading was not recognized.
catalog = {
    "ISBN-13": "9780306406157", "ISSN": "12345679", "GTIN-14": "12345678901231",
    "UPC-A": "123456789012", "EAN-13": "4006381333931", "EAN-8": "12345670",
    "Barcode": "4006381333931", "SKU": "12345678901231",
}
full_width = str.maketrans("0123456789", "０１２３４５６７８９")
check_export([
    [*catalog, "GTIN count", "ISBN price", "EAN quantity"],
    [*catalog.values(), 7, 12.5, 23],
    [*(value.translate(full_width) for value in catalog.values()), 9, 10.5, 27],
])
print("Calamine verified literal catalog IDs in ASCII and full-width digits alongside numeric amounts.")
