"""Build synthetic test fixtures from the blank IRS Form 1040 (tests/f1040.pdf).

Every value here is fake. Writes:
  tests/fixture_fillable.pdf   AcroForm widgets filled with fake data
  tests/fixture_flat.pdf       same, flattened (values baked into page content, no form)
  tests/fixture_scanned.pdf    flat version rasterised at 300 dpi, no text layer
  tests/fake_values.json       identifiers that must vanish, income figures that must survive

Digit groups are written split (J("123", "45", ...)) on purpose: some editors and
tooling rewrite literal SSN-shaped strings, which would silently corrupt the fixtures.
"""
import json
import pathlib

import pymupdf

HERE = pathlib.Path(__file__).resolve().parent
BLANK = HERE / "f1040.pdf"


def J(*parts):
    return "".join(parts)


SSN_DIGITS = J("123", "45", "6789")
SSN = J("123", "-", "45", "-", "6789")
SP_DIGITS = J("987", "65", "4321")
SP_SSN = J("987", "-", "65", "-", "4321")
DEP1 = J("987", "65", "4322")
DEP2 = J("912", "70", "1234")          # ITIN-shaped
ROUTING = J("0110", "00015")            # passes the ABA checksum
ACCOUNT = J("000123", "456789")
DES_PHONE = J("(555) ", "010", "-", "0199")
DES_PIN = J("246", "80")
IP_PIN = J("135", "790")
SP_IP_PIN = J("246", "813")
PHONE = J("555", "-", "201", "-", "0123")
EMAIL = "testy@example.com"
PTIN = J("P", "1234", "5678")
FIRM_PHONE = J("555", ".", "303", ".", "0144")
FIRM_EIN = J("12", "-", "3456", "789")
ZIP = J("999", "01")

# field-name suffix -> fake value
FIELDS = {
    # page 1 identity block
    "f1_14[0]": "TESTY Q", "f1_15[0]": "MCFAKERSON", "f1_16[0]": SSN_DIGITS,
    "f1_17[0]": "FAKEY R", "f1_18[0]": "MCFAKERSON", "f1_19[0]": SP_DIGITS,
    "f1_20[0]": "123 FAKE STREET", "f1_21[0]": "4B",
    "f1_22[0]": "NOWHERESVILLE", "f1_23[0]": "ZZ", "f1_24[0]": ZIP,
    # dependents table (rows are attributes, columns are dependents)
    "f1_31[0]": "KIDDO", "f1_35[0]": "MCFAKERSON", "f1_39[0]": DEP1, "f1_43[0]": "SON",
    "f1_32[0]": "TINYTOT", "f1_36[0]": "MCFAKERSON", "f1_40[0]": DEP2, "f1_44[0]": "DAUGHTER",
    # income, page 1
    "f1_47[0]": "87654", "f1_57[0]": "87654", "f1_59[0]": "1,234",
    "f1_73[0]": "88,888", "f1_75[0]": "88,888",
    # page 2 figures
    "f2_01[0]": "88,888", "f2_02[0]": "15,750", "f2_06[0]": "73,138", "f2_31[0]": "2,345",
    # direct deposit
    "f2_32[0]": ROUTING, "f2_33[0]": ACCOUNT,
    # third party designee
    "f2_37[0]": "DESI NATED", "f2_38[0]": DES_PHONE, "f2_39[0]": DES_PIN,
    # sign here
    "f2_40[0]": "TESTER", "f2_41[0]": IP_PIN, "f2_42[0]": "QA LEAD", "f2_43[0]": SP_IP_PIN,
    "f2_44[0]": PHONE, "f2_45[0]": EMAIL,
    # paid preparer
    "f2_46[0]": "PRUDENCE PREPWELL", "f2_47[0]": PTIN, "f2_48[0]": "FAKE TAX CO",
    "f2_49[0]": FIRM_PHONE, "f2_50[0]": "1 NOPE ROAD NOWHERESVILLE ZZ " + ZIP,
    "f2_51[0]": FIRM_EIN,
}

# Values that must not survive in ANY mode.
IDENTIFIERS = [
    "TESTY", "MCFAKERSON", "FAKEY", SSN, SSN_DIGITS, SP_SSN, SP_DIGITS,
    "123 FAKE STREET", "NOWHERESVILLE", ZIP, "KIDDO", "TINYTOT", DEP1, DEP2,
    ROUTING, ACCOUNT, "DESI NATED", DES_PHONE, J("555", "010", "0199"), DES_PIN,
    IP_PIN, SP_IP_PIN, PHONE, EMAIL, "PRUDENCE PREPWELL", PTIN, "FAKE TAX CO", FIRM_PHONE,
    "1 NOPE ROAD", FIRM_EIN,
]
# Income figures: must survive in identifiers mode, must vanish in strict mode.
INCOME = ["87654", "1,234", "88,888", "15,750", "73,138", "2,345"]


def fill(doc):
    for page in doc:
        for w in page.widgets():
            for suffix, val in FIELDS.items():
                if w.field_name.endswith("." + suffix):
                    w.field_value = val
                    w.update()
            if w.field_name.endswith("c2_16[0]"):  # checking account box
                w.field_value = w.on_state()
                w.update()


# A plain text page exercising each pattern rule (and --names) outside the 1040 layout.
PAT = {
    "name": "Jane Roe", "spouse": "Johnny Public",
    "ssn9": J("123", "45", "6780"), "itin": J("912", "-", "70", "-", "1235"), "ein": J("98", "-", "7654321"),
    "dob": J("04", "/", "15", "/", "1985"), "routing": J("0210", "00021"), "account": J("44556", "67788"),
    "pin5": J("135", "79"), "ippin": J("864", "209"), "phone": J("(555) ", "777", "-", "0102"),
    "email": "jane.roe@example.org", "ptin": J("P", "8765", "4321"),
}
PAT_LINES = [
    "Supplemental statement (synthetic test data)",
    "Taxpayer: " + PAT["name"] + "    Spouse: " + PAT["spouse"],
    "Your social security number " + PAT["ssn9"],
    "Spouse ITIN " + PAT["itin"],
    "Employer identification number " + PAT["ein"],
    "Date of birth: " + PAT["dob"],
    "Bank routing " + PAT["routing"],
    "Checking account no. " + PAT["account"],
    "Self-select PIN " + PAT["pin5"],
    "Identity Protection PIN " + PAT["ippin"],
    "Daytime phone " + PAT["phone"],
    "Email " + PAT["email"],
    "Preparer PTIN " + PAT["ptin"],
    "Wages 52,000",
    "Interest income 1,075.50",
    "Refund due $3,456",
]
PAT_INCOME = ["52,000", "1,075.50", "3,456"]


def make_patterns():
    doc = pymupdf.open()
    page = doc.new_page()
    for i, line in enumerate(PAT_LINES):
        page.insert_text((72, 80 + 22 * i), line, fontsize=11)
    doc.save(HERE / "fixture_patterns.pdf")


def main():
    make_patterns()
    doc = pymupdf.open(BLANK)
    fill(doc)
    # leakable extras the scrubber must remove
    doc.set_metadata({"author": "TESTY MCFAKERSON", "title": "2025 Form 1040", "subject": "SSN " + SSN})
    doc.set_xml_metadata('<x:xmpmeta xmlns:x="adobe:ns:meta/"><note>TESTY MCFAKERSON ' + SSN + '</note></x:xmpmeta>')
    doc.embfile_add("notes.txt", ("TESTY MCFAKERSON " + SSN + " routing " + ROUTING).encode())
    doc[0].add_text_annot((300, 20), "Call TESTY at " + PHONE)
    doc.save(HERE / "fixture_fillable.pdf", garbage=3, deflate=True)

    flat = pymupdf.open(HERE / "fixture_fillable.pdf")
    flat.bake()
    flat.xref_set_key(flat.pdf_catalog(), "AcroForm", "null")
    flat.save(HERE / "fixture_flat.pdf", garbage=4, deflate=True)

    scan = pymupdf.open()
    for page in pymupdf.open(HERE / "fixture_flat.pdf"):
        pix = page.get_pixmap(dpi=300, colorspace=pymupdf.csGRAY)
        p = scan.new_page(width=page.rect.width, height=page.rect.height)
        p.insert_image(p.rect, pixmap=pix)
    scan.save(HERE / "fixture_scanned.pdf", garbage=4, deflate=True)

    (HERE / "fake_values.json").write_text(json.dumps({
        "identifiers": IDENTIFIERS, "income": INCOME,
        "patterns_identifiers": [v for v in PAT.values()] + ["Jane", "Roe", "Johnny"], "patterns_income": PAT_INCOME,
        "patterns_names": PAT["name"] + "," + PAT["spouse"]}, indent=1))
    print("fixtures written")


if __name__ == "__main__":
    main()
