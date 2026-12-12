from datetime import datetime, timedelta
import html
from pathlib import Path
import secrets
import string
import uuid

from fastapi import Depends, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy import desc, text
from sqlalchemy.orm import Session

from database import Base, engine, get_db
from models import (
    CampusFile,
    CostEstimate,
    Document,
    Feedback,
    PrintOrder,
    QRPass,
    RecentActivity,
    Student,
    TemporaryVault,
)

app = FastAPI(
    title="Automation for Amenities API",
    description="Backend API for the student printing dashboard",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5500",
        "http://127.0.0.1:5500",
        "http://localhost:3000",
        "http://127.0.0.1:8000",
        "https://demo-nine-black-11.vercel.app",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

BASE_DIR = Path(__file__).resolve().parent
UPLOAD_DIR = BASE_DIR / "uploads"
VAULT_DIR = UPLOAD_DIR / "vault"
CAMPUS_DIR = UPLOAD_DIR / "campus"
QR_DIR = UPLOAD_DIR / "qr"

for folder in (VAULT_DIR, CAMPUS_DIR, QR_DIR):
    folder.mkdir(parents=True, exist_ok=True)

app.mount("/uploads", StaticFiles(directory=str(UPLOAD_DIR)), name="uploads")

MAX_FILE_SIZE = 50 * 1024 * 1024
VAULT_HOURS = 3
CAMPUS_FILE_HOURS = 3

ALLOWED_EXTENSIONS = {
    ".pdf",
    ".doc",
    ".docx",
    ".ppt",
    ".pptx",
    ".txt",
    ".jpg",
    ".jpeg",
    ".png",
}

PRINT_RATES = {
    "Black & White": 2,
    "Colour": 10,
}

ALLOWED_ORDER_STATUSES = {
    "Order Placed",
    "Order Confirmed",
    "Processing",
    "Printing",
    "Ready for Collection",
    "Collected",
    "Completed",
}


@app.on_event("startup")
def on_startup():
    # Create all tables defined in models.py in the MySQL database.
    Base.metadata.create_all(bind=engine)


def success(data, message="Success"):
    return {"success": True, "message": message, "data": data}


def save_activity(
    db: Session,
    student_id: int,
    title: str,
    description: str,
    order_id: int | None = None,
):
    db.add(
        RecentActivity(
            student_id=student_id,
            order_id=order_id,
            activity_title=title,
            activity_description=description,
        )
    )


def generate_tracking_id(db: Session) -> str:
    characters = string.ascii_uppercase + string.digits
    while True:
        random_part = "".join(secrets.choice(characters) for _ in range(5))
        tracking_id = f"AFA-{datetime.now().strftime('%y%m%d')}-{random_part}"
        if not db.query(PrintOrder).filter(PrintOrder.tracking_id == tracking_id).first():
            return tracking_id


def generate_order_code(db: Session) -> str:
    for _ in range(100):
        code = str(secrets.randbelow(900000) + 100000)
        if not db.query(PrintOrder).filter(PrintOrder.order_code == code).first():
            return code
    raise HTTPException(status_code=503, detail="Unable to generate a unique six-digit order code.")


def generate_collection_code(db: Session) -> str:
    for _ in range(100):
        code = str(secrets.randbelow(9000) + 1000)
        if not db.query(QRPass).filter(QRPass.pass_token == code).first():
            return code
    raise HTTPException(status_code=503, detail="Unable to generate a unique four-digit collection code.")


def get_file_extension(filename: str) -> str:
    return Path(filename or "").suffix.lower()


async def save_upload_file(upload_file: UploadFile, folder: Path) -> tuple[Path, int]:
    extension = get_file_extension(upload_file.filename or "")
    if extension not in ALLOWED_EXTENSIONS:
        raise HTTPException(status_code=415, detail="This file type is not supported.")

    contents = await upload_file.read()
    if not contents:
        raise HTTPException(status_code=400, detail="The uploaded file is empty.")
    if len(contents) > MAX_FILE_SIZE:
        raise HTTPException(status_code=413, detail="File size exceeds the 50 MB limit.")

    destination = folder / f"{uuid.uuid4().hex}{extension}"
    with open(destination, "wb") as out_file:
        out_file.write(contents)

    return destination, len(contents)


def delete_physical_file(file_path: str | None):
    if not file_path:
        return
    path = Path(file_path)
    if path.exists() and path.is_file():
        path.unlink()


def get_order_response(order: PrintOrder, db: Session) -> dict:
    document = db.query(Document).filter(Document.document_id == order.document_id).first()
    qr_pass = db.query(QRPass).filter(QRPass.order_id == order.order_id).first()
    estimate = db.query(CostEstimate).filter(CostEstimate.order_id == order.order_id).first()
    student = db.query(Student).filter(Student.student_id == order.student_id).first()

    return {
        "orderId": order.order_id,
        "orderCode": order.order_code or generate_order_code(db),
        "trackingId": order.tracking_id,
        "studentName": student.student_name if student else "",
        "rollNumber": student.roll_number if student else "",
        "department": student.department if student else "",
        "documentId": order.document_id,
        "documentName": document.file_name if document else "",
        "service": order.print_type,
        "copies": order.copies,
        "pages": order.pages,
        "selectedPages": order.selected_pages or [],
        "sides": order.print_sides,
        "orientation": order.orientation,
        "paperSize": order.paper_size or "A4",
        "pagesPerSheet": order.pages_per_sheet or 1,
        "margins": order.margins or "Default",
        "scale": order.scale or "Default",
        "scalePercent": order.scale_percent or 100,
        "headersFooters": bool(order.headers_footers),
        "backgroundGraphics": bool(order.background_graphics),
        "notes": order.notes or "",
        "status": order.status,
        "estimatedCost": float(estimate.total_cost) if estimate else 0.0,
        "collectionCode": qr_pass.pass_token if qr_pass else None,
        "qrImagePath": qr_pass.qr_image_path if qr_pass else None,
        "createdAt": order.created_at.isoformat() if order.created_at else None,
    }


def build_order_print_summary(order: PrintOrder, qr_pass: QRPass, db: Session) -> dict:
    student = db.query(Student).filter(Student.student_id == order.student_id).first()
    document = db.query(Document).filter(Document.document_id == order.document_id).first()
    estimate = db.query(CostEstimate).filter(CostEstimate.order_id == order.order_id).first()

    selected_pages = order.selected_pages or []
    scale_display = (
        f"Custom ({order.scale_percent or 100}%)"
        if order.scale == "Custom"
        else (order.scale or "Default")
    )

    return {
        "valid": qr_pass.pass_status == "Active",
        "collection_code": qr_pass.pass_token,
        "pass_status": qr_pass.pass_status,
        "order_code": order.order_code or "",
        "tracking_id": order.tracking_id,
        "status": order.status,
        "created_at": order.created_at.isoformat() if order.created_at else None,
        "student_name": student.student_name if student else "",
        "roll_number": student.roll_number if student else "",
        "department": student.department if student else "",
        "document_name": document.file_name if document else "",
        "print_type": order.print_type,
        "copies": order.copies,
        "total_pages": order.pages,
        "selected_pages": selected_pages,
        "printable_page_count": len(selected_pages) if selected_pages else order.pages,
        "print_sides": order.print_sides,
        "orientation": order.orientation,
        "paper_size": order.paper_size or "A4",
        "pages_per_sheet": order.pages_per_sheet or 1,
        "margins": order.margins or "Default",
        "scale": scale_display,
        "headers_footers": bool(order.headers_footers),
        "background_graphics": bool(order.background_graphics),
        "notes": order.notes or "",
        "estimated_cost": float(estimate.total_cost) if estimate else 0.0,
    }


@app.get("/")
def home():
    return {"message": "Automation for Amenities API is running", "status": "online"}


@app.get("/health")
def health(db: Session = Depends(get_db)):
    try:
        db.execute(text("SELECT 1"))
        return {"success": True, "database": "MySQL connected", "status": "healthy"}
    except Exception:
        raise HTTPException(status_code=503, detail="Database connection failed.")


class LoginRequest(BaseModel):
    student_name: str
    roll_number: str
    department: str


@app.post("/login")
def student_login(request: LoginRequest, db: Session = Depends(get_db)):
    name = request.student_name.strip()
    roll = request.roll_number.strip()
    department = request.department.strip()

    if not name or not roll or not department:
        raise HTTPException(status_code=400, detail="Enter all student details.")

    student = (
        db.query(Student)
        .filter(Student.roll_number == roll, Student.department == department)
        .first()
    )

    if student:
        student.student_name = name
    else:
        student = Student(student_name=name, roll_number=roll, department=department)
        db.add(student)
        db.flush()

    save_activity(
        db,
        student.student_id,
        "Student Logged In",
        f"{name} logged into the dashboard.",
    )
    db.commit()
    db.refresh(student)

    return success(
        {
            "student_id": student.student_id,
            "student_name": student.student_name,
            "roll_number": student.roll_number,
            "department": student.department,
        }
    )


@app.post("/vault/upload")
async def upload_to_vault(
    student_id: int = Form(...),
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
):
    student = db.query(Student).filter(Student.student_id == student_id).first()
    if not student:
        raise HTTPException(status_code=404, detail="Student not found.")

    destination, file_size = await save_upload_file(file, VAULT_DIR)
    now = datetime.now()

    vault_record = TemporaryVault(
        student_id=student_id,
        file_name=file.filename,
        file_path=str(destination),
        file_size=file_size,
        saved_at=now,
        expires_at=now + timedelta(hours=VAULT_HOURS),
    )
    db.add(vault_record)
    save_activity(
        db,
        student_id,
        "File Added to Temporary Vault",
        f"{file.filename} was uploaded.",
    )
    db.commit()
    db.refresh(vault_record)

    return success(
        {
            "vault_id": vault_record.vault_id,
            "file_name": vault_record.file_name,
            "file_size": vault_record.file_size,
            "expires_at": vault_record.expires_at.isoformat(),
        },
        "File uploaded successfully.",
    )


@app.get("/vault/{student_id}")
def get_vault_files(student_id: int, db: Session = Depends(get_db)):
    now = datetime.now()
    expired_files = (
        db.query(TemporaryVault)
        .filter(TemporaryVault.student_id == student_id, TemporaryVault.expires_at <= now)
        .all()
    )
    for item in expired_files:
        delete_physical_file(item.file_path)
        db.delete(item)
    if expired_files:
        db.commit()

    files = (
        db.query(TemporaryVault)
        .filter(TemporaryVault.student_id == student_id, TemporaryVault.expires_at > now)
        .order_by(desc(TemporaryVault.saved_at))
        .all()
    )

    return success(
        [
            {
                "vault_id": item.vault_id,
                "file_name": item.file_name,
                "file_size": item.file_size,
                "saved_at": item.saved_at.isoformat(),
                "expires_at": item.expires_at.isoformat(),
            }
            for item in files
        ]
    )


@app.get("/vault/file/{vault_id}")
def get_vault_file_content(vault_id: int, db: Session = Depends(get_db)):
    item = db.query(TemporaryVault).filter(TemporaryVault.vault_id == vault_id).first()
    if not item:
        raise HTTPException(status_code=404, detail="Vault file not found.")

    if item.expires_at <= datetime.now():
        delete_physical_file(item.file_path)
        db.delete(item)
        db.commit()
        raise HTTPException(status_code=410, detail="Vault file has expired.")

    path = Path(item.file_path)
    if not path.exists() or not path.is_file():
        raise HTTPException(status_code=404, detail="Stored file not found on disk.")

    return FileResponse(path=str(path), filename=item.file_name)


@app.delete("/vault/{vault_id}")
def delete_vault_file(vault_id: int, student_id: int, db: Session = Depends(get_db)):
    item = (
        db.query(TemporaryVault)
        .filter(TemporaryVault.vault_id == vault_id, TemporaryVault.student_id == student_id)
        .first()
    )
    if not item:
        raise HTTPException(status_code=404, detail="Vault file not found.")

    delete_physical_file(item.file_path)
    db.delete(item)
    db.commit()

    return success({"vault_id": vault_id}, "File deleted successfully.")


class OrderRequest(BaseModel):
    student_id: int
    vault_id: int | str
    print_type: str
    copies: int = Field(ge=1, le=500)
    pages: int = Field(ge=1, le=10000)
    selected_pages: list[int]
    print_sides: str = "Single-sided"
    orientation: str = "Portrait"
    paper_size: str = "A4"
    pages_per_sheet: int = Field(default=1, ge=1, le=16)
    margins: str = "Default"
    scale: str = "Default"
    scale_percent: int = Field(default=100, ge=10, le=200)
    headers_footers: bool = True
    background_graphics: bool = False
    notes: str = ""


@app.post("/orders")
def create_order(request: OrderRequest, db: Session = Depends(get_db)):
    student = db.query(Student).filter(Student.student_id == request.student_id).first()
    if not student:
        raise HTTPException(status_code=404, detail="Student not found.")

    vault_query = db.query(TemporaryVault).filter(TemporaryVault.student_id == request.student_id)
    if str(request.vault_id).isdigit():
        vault_file = vault_query.filter(TemporaryVault.vault_id == int(request.vault_id)).first()
    else:
        vault_file = vault_query.order_by(desc(TemporaryVault.saved_at)).first()

    if not vault_file:
        raise HTTPException(status_code=404, detail="Temporary file not found.")

    if vault_file.expires_at <= datetime.now():
        raise HTTPException(status_code=410, detail="The uploaded file has expired.")

    if request.print_type not in PRINT_RATES:
        raise HTTPException(status_code=422, detail="Invalid printing type.")

    selected_pages = sorted(set(request.selected_pages))
    if not selected_pages or any(page < 1 or page > request.pages for page in selected_pages):
        raise HTTPException(status_code=422, detail="Invalid selected page numbers.")

    document = Document(
        student_id=request.student_id,
        file_name=vault_file.file_name,
        file_path=vault_file.file_path,
        file_type=get_file_extension(vault_file.file_name).lstrip("."),
        file_size=vault_file.file_size,
        page_count=request.pages,
        document_status="Order Placed",
    )
    db.add(document)
    db.flush()

    rate = PRINT_RATES[request.print_type]
    printable_pages = len(selected_pages)
    total_cost = rate * printable_pages * request.copies

    tracking_id = generate_tracking_id(db)
    order_code = generate_order_code(db)
    collection_code = generate_collection_code(db)

    order = PrintOrder(
        order_code=order_code,
        tracking_id=tracking_id,
        student_id=request.student_id,
        document_id=document.document_id,
        print_type=request.print_type,
        copies=request.copies,
        selected_pages=selected_pages,
        pages=request.pages,
        print_sides=request.print_sides,
        orientation=request.orientation,
        paper_size=request.paper_size,
        pages_per_sheet=request.pages_per_sheet,
        margins=request.margins,
        scale=request.scale,
        scale_percent=request.scale_percent if request.scale == "Custom" else 100,
        headers_footers=request.headers_footers,
        background_graphics=request.background_graphics,
        notes=request.notes,
        status="Order Placed",
    )
    db.add(order)
    db.flush()

    db.add(
        CostEstimate(
            order_id=order.order_id,
            cost_per_page=rate,
            total_pages=printable_pages,
            copies=request.copies,
            total_cost=total_cost,
        )
    )

    db.add(
        QRPass(
            order_id=order.order_id,
            pass_token=collection_code,
            qr_image_path=None,
            pass_status="Active",
        )
    )

    save_activity(
        db,
        request.student_id,
        "Printing Order Placed",
        f"Order {tracking_id} was placed for {vault_file.file_name}.",
        order.order_id,
    )

    db.commit()
    db.refresh(order)

    return success(get_order_response(order, db), "Printing order placed successfully.")


@app.get("/orders/track/{tracking_id}")
def track_order(tracking_id: str, db: Session = Depends(get_db)):
    clean = tracking_id.strip()
    order = (
        db.query(PrintOrder)
        .filter((PrintOrder.tracking_id == clean) | (PrintOrder.order_code == clean))
        .first()
    )
    if not order:
        raise HTTPException(status_code=404, detail="No order found with this tracking ID.")

    return success(get_order_response(order, db))


@app.get("/students/{student_id}/orders")
def student_orders(student_id: int, db: Session = Depends(get_db)):
    orders = (
        db.query(PrintOrder)
        .filter(PrintOrder.student_id == student_id)
        .order_by(desc(PrintOrder.created_at))
        .all()
    )
    return success([get_order_response(order, db) for order in orders])


@app.get("/qr/verify/{pass_token}")
def verify_qr_pass(pass_token: str, db: Session = Depends(get_db)):
    clean_code = pass_token.strip()
    if len(clean_code) != 4 or not clean_code.isdigit():
        raise HTTPException(status_code=422, detail="Collection code must contain exactly four digits.")
    qr_pass = db.query(QRPass).filter(QRPass.pass_token == clean_code).first()
    if not qr_pass:
        raise HTTPException(status_code=404, detail="Invalid collection code.")
    if qr_pass.pass_status != "Active":
        raise HTTPException(status_code=400, detail="This collection pass is not active.")

    order = db.query(PrintOrder).filter(PrintOrder.order_id == qr_pass.order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="Related order not found.")

    details = build_order_print_summary(order, qr_pass, db)
    return success(details, "Valid collection pass.")


@app.get("/qr/pass/{pass_token}", response_class=HTMLResponse)
def view_qr_pass_details(pass_token: str, db: Session = Depends(get_db)):
    clean_code = pass_token.strip()
    if len(clean_code) != 4 or not clean_code.isdigit():
        raise HTTPException(status_code=422, detail="Collection code must contain exactly four digits.")

    qr_pass = db.query(QRPass).filter(QRPass.pass_token == clean_code).first()
    if not qr_pass:
        raise HTTPException(status_code=404, detail="Invalid collection code.")

    order = db.query(PrintOrder).filter(PrintOrder.order_id == qr_pass.order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="Related order not found.")

    d = build_order_print_summary(order, qr_pass, db)
    e = html.escape

    pages_str = (
        ", ".join(str(p) for p in d["selected_pages"])
        if d["selected_pages"]
        else f"All ({d['total_pages']})"
    )
    created_str = d["created_at"] or "—"

    rows = [
        ("Collection Code", d["collection_code"]),
        ("Pass Status", d["pass_status"]),
        ("Tracking ID", d["tracking_id"]),
        ("Order Code", d["order_code"] or "—"),
        ("Order Status", d["status"]),
        ("Placed At", created_str),
        ("Student Name", d["student_name"]),
        ("Roll Number", d["roll_number"]),
        ("Department", d["department"]),
        ("Document Name", d["document_name"]),
        ("Printing Type", d["print_type"]),
        ("Printing Sides", d["print_sides"]),
        ("Orientation", d["orientation"]),
        ("Paper Size", d["paper_size"]),
        ("Pages per Sheet", str(d["pages_per_sheet"])),
        ("Margins", d["margins"]),
        ("Scale", d["scale"]),
        ("Total Pages", str(d["total_pages"])),
        ("Selected Pages", pages_str),
        ("Copies", str(d["copies"])),
        ("Headers & Footers", "Enabled" if d["headers_footers"] else "Disabled"),
        ("Background Graphics", "Enabled" if d["background_graphics"] else "Disabled"),
        ("Estimated Cost", f"₹{d['estimated_cost']:g}"),
        ("Instructions / Notes", d["notes"] if d["notes"] else "None"),
    ]

    table_rows_html = "\n".join(
        f"<tr><th>{e(label)}</th><td>{e(val)}</td></tr>" for label, val in rows
    )

    page_html = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Print Pass — {e(d["tracking_id"])}</title>
  <style>
    body {{
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #f1f5f9;
      color: #0f172a;
      margin: 0;
      padding: 16px;
    }}
    .card {{
      max-width: 560px;
      margin: 0 auto;
      background: #ffffff;
      border-radius: 16px;
      overflow: hidden;
      box-shadow: 0 10px 28px rgba(15, 23, 42, 0.12);
      border: 1px solid #e2e8f0;
    }}
    .header {{
      background: #071a36;
      color: #ffffff;
      padding: 20px;
    }}
    .header .eyebrow {{
      font-size: 12px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #f5ce68;
      font-weight: 700;
    }}
    .header h1 {{
      margin: 6px 0 4px;
      font-size: 20px;
    }}
    .code-pill {{
      display: inline-block;
      margin-top: 8px;
      background: #fef6df;
      color: #071a36;
      font-weight: 800;
      font-size: 18px;
      padding: 6px 14px;
      border-radius: 999px;
      letter-spacing: 0.08em;
    }}
    table {{
      width: 100%;
      border-collapse: collapse;
    }}
    th, td {{
      padding: 11px 16px;
      text-align: left;
      border-bottom: 1px solid #e2e8f0;
      font-size: 14px;
      vertical-align: top;
      overflow-wrap: anywhere;
    }}
    th {{
      width: 42%;
      color: #475569;
      font-weight: 600;
      background: #f8fafc;
    }}
    td {{
      color: #0f172a;
      font-weight: 600;
    }}
    tr:last-child th, tr:last-child td {{
      border-bottom: none;
    }}
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <div class="eyebrow">Automation for Amenities • Print Details</div>
      <h1>{e(d["document_name"])}</h1>
      <div>Tracking ID: <strong>{e(d["tracking_id"])}</strong> • Status: <strong>{e(d["status"])}</strong></div>
      <div class="code-pill">Collection Code: {e(d["collection_code"])}</div>
    </div>
    <table>
      {table_rows_html}
    </table>
  </div>
</body>
</html>"""
    return HTMLResponse(content=page_html, status_code=200)


class OrderStatusRequest(BaseModel):
    status: str


@app.patch("/orders/{order_id}/status")
def update_order_status(order_id: int, request: OrderStatusRequest, db: Session = Depends(get_db)):
    if request.status not in ALLOWED_ORDER_STATUSES:
        raise HTTPException(status_code=422, detail="Invalid order status.")

    order = db.query(PrintOrder).filter(PrintOrder.order_id == order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="Order not found.")

    previous_status = order.status
    order.status = request.status
    save_activity(
        db,
        order.student_id,
        "Printing Order Updated",
        f"{previous_status} changed to {request.status}",
        order.order_id,
    )
    db.commit()
    db.refresh(order)

    return success(get_order_response(order, db), "Order status updated.")


@app.get("/students/{student_id}/activities")
def get_recent_activities(student_id: int, db: Session = Depends(get_db)):
    activities = (
        db.query(RecentActivity)
        .filter(RecentActivity.student_id == student_id)
        .order_by(desc(RecentActivity.created_at))
        .limit(50)
        .all()
    )
    return success(
        [
            {
                "activity_id": item.activity_id,
                "title": item.activity_title,
                "description": item.activity_description,
                "created_at": item.created_at.isoformat() if item.created_at else None,
            }
            for item in activities
        ]
    )


@app.post("/campus-files/upload")
async def upload_campus_file(
    student_id: int = Form(...),
    title: str = Form(""),
    subject: str = Form("General"),
    description: str = Form(""),
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
):
    student = db.query(Student).filter(Student.student_id == student_id).first()
    if not student:
        raise HTTPException(status_code=404, detail="Student not found.")

    destination, file_size = await save_upload_file(file, CAMPUS_DIR)
    clean_title = title.strip() or file.filename

    campus_file = CampusFile(
        student_id=student_id,
        file_name=file.filename,
        file_path=str(destination),
        title=clean_title,
        subject=subject,
        description=description,
        file_size=file_size,
    )
    db.add(campus_file)
    save_activity(
        db,
        student_id,
        "File Shared to Campus Library",
        f"{clean_title} was shared.",
    )
    db.commit()
    db.refresh(campus_file)

    return success(
        {
            "campus_file_id": campus_file.campus_file_id,
            "file_name": campus_file.file_name,
            "title": campus_file.title,
            "subject": campus_file.subject,
            "description": campus_file.description,
            "file_size": campus_file.file_size,
            "uploaded_at": campus_file.uploaded_at.isoformat(),
        },
        "Campus file uploaded successfully.",
    )


@app.get("/campus-files")
def get_campus_files(db: Session = Depends(get_db)):
    expiry_limit = datetime.now() - timedelta(hours=CAMPUS_FILE_HOURS)
    expired_files = db.query(CampusFile).filter(CampusFile.uploaded_at <= expiry_limit).all()
    for item in expired_files:
        delete_physical_file(item.file_path)
        db.delete(item)
    if expired_files:
        db.commit()

    files = db.query(CampusFile).order_by(desc(CampusFile.uploaded_at)).all()
    return success(
        [
            {
                "campus_file_id": item.campus_file_id,
                "student_id": item.student_id,
                "file_name": item.file_name,
                "title": item.title,
                "subject": item.subject,
                "description": item.description,
                "file_size": item.file_size,
                "uploaded_at": item.uploaded_at.isoformat() if item.uploaded_at else None,
            }
            for item in files
        ]
    )


@app.get("/campus-files/{campus_file_id}/download")
def download_campus_file(campus_file_id: int, db: Session = Depends(get_db)):
    item = db.query(CampusFile).filter(CampusFile.campus_file_id == campus_file_id).first()
    if not item:
        raise HTTPException(status_code=404, detail="Campus file not found.")

    path = Path(item.file_path)
    if not path.exists():
        raise HTTPException(status_code=404, detail="File is no longer available.")

    return FileResponse(path=str(path), filename=item.file_name)


class FeedbackRequest(BaseModel):
    student_id: int
    category: str
    rating: int = Field(ge=1, le=5)
    message: str = Field(min_length=1, max_length=1000)


@app.post("/feedback")
def submit_feedback(request: FeedbackRequest, db: Session = Depends(get_db)):
    student = db.query(Student).filter(Student.student_id == request.student_id).first()
    if not student:
        raise HTTPException(status_code=404, detail="Student not found.")

    clean_message = request.message.strip()
    feedback = Feedback(
        student_id=request.student_id,
        category=request.category,
        rating=request.rating,
        message=clean_message,
    )
    db.add(feedback)
    save_activity(
        db,
        request.student_id,
        "Feedback Submitted",
        f"Feedback about {request.category} was submitted.",
    )
    db.commit()
    db.refresh(feedback)

    return success(
        {
            "feedback_id": feedback.feedback_id,
            "category": feedback.category,
            "rating": feedback.rating,
            "message": feedback.message,
            "created_at": feedback.created_at.isoformat() if feedback.created_at else None,
        },
        "Feedback submitted successfully.",
    )


@app.get("/students/{student_id}/feedback")
def get_student_feedback(student_id: int, db: Session = Depends(get_db)):
    records = (
        db.query(Feedback)
        .filter(Feedback.student_id == student_id)
        .order_by(desc(Feedback.created_at))
        .all()
    )
    return success(
        [
            {
                "feedback_id": item.feedback_id,
                "category": item.category,
                "rating": item.rating,
                "message": item.message,
                "created_at": item.created_at.isoformat() if item.created_at else None,
            }
            for item in records
        ]
    )
