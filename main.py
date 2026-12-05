
import os
import uuid
import secrets
import qrcode
import pymupdf as fitz

from pathlib import Path
from dotenv import load_dotenv

from fastapi import (
    FastAPI,
    Depends,
    HTTPException,
    UploadFile,
    File,
    Query
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session
from sqlalchemy import text

from database import engine, get_db, Base

from models import (
    Student,
    Document,
    PrintOrder,
    CostEstimate,
    QRPass,
    RecentActivity
)


# --------------------------------------------------
# ENVIRONMENT
# --------------------------------------------------

load_dotenv()

app = FastAPI(title="Automation for Amenities API")


# --------------------------------------------------
# CORS
# --------------------------------------------------

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5500",
        "http://127.0.0.1:5500",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "https://demo-nine-black-11.vercel.app"
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"]
)


# --------------------------------------------------
# DATABASE
# --------------------------------------------------

Base.metadata.create_all(bind=engine)


# --------------------------------------------------
# FILE STORAGE
# --------------------------------------------------

UPLOAD_DIR = Path("uploads")
UPLOAD_DIR.mkdir(exist_ok=True)

GENERATED_DIR = Path("generated")
GENERATED_DIR.mkdir(exist_ok=True)

QR_DIR = Path("qr_codes")
QR_DIR.mkdir(exist_ok=True)

MAX_FILE_SIZE = 50 * 1024 * 1024

ALLOWED_EXTENSIONS = {
    ".pdf",
    ".doc",
    ".docx",
    ".ppt",
    ".pptx",
    ".txt",
    ".csv",
    ".xls",
    ".xlsx",
    ".jpg",
    ".jpeg",
    ".png"
}

# Set PUBLIC_API_URL in .env when deploying the backend.
PUBLIC_API_URL = os.getenv(
    "PUBLIC_API_URL",
    "http://127.0.0.1:8000"
).rstrip("/")


# --------------------------------------------------
# HOME
# --------------------------------------------------

@app.get("/")
def home():
    return {
        "message": "Automation for Amenities Backend is Running!"
    }


# --------------------------------------------------
# DATABASE HEALTH CHECK
# --------------------------------------------------

@app.get("/health")
def health_check(db: Session = Depends(get_db)):
    try:
        db.execute(text("SELECT 1"))

        return {
            "status": "connected",
            "database": "PostgreSQL"
        }

    except Exception:
        raise HTTPException(
            status_code=500,
            detail="Database connection failed"
        )


# --------------------------------------------------
# STUDENT LOGIN
# --------------------------------------------------

class StudentLogin(BaseModel):
    student_name: str = Field(min_length=1, max_length=100)
    roll_number: str = Field(min_length=1, max_length=30)
    department: str = Field(min_length=1, max_length=100)


@app.post("/login")
def student_login(
    student: StudentLogin,
    db: Session = Depends(get_db)
):
    roll_number = student.roll_number.strip()

    existing_student = db.query(Student).filter(
        Student.roll_number == roll_number
    ).first()

    if existing_student:

        existing_student.student_name = student.student_name.strip()
        existing_student.department = student.department.strip()

        db.commit()
        db.refresh(existing_student)

        return {
            "message": "Login successful",
            "student_id": existing_student.student_id,
            "student_name": existing_student.student_name,
            "roll_number": existing_student.roll_number,
            "department": existing_student.department
        }

    new_student = Student(
        student_name=student.student_name.strip(),
        roll_number=roll_number,
        department=student.department.strip()
    )

    try:
        db.add(new_student)
        db.commit()
        db.refresh(new_student)

        return {
            "message": "Student registered successfully",
            "student_id": new_student.student_id,
            "student_name": new_student.student_name,
            "roll_number": new_student.roll_number,
            "department": new_student.department
        }

    except Exception:
        db.rollback()

        raise HTTPException(
            status_code=500,
            detail="Unable to register student."
        )


# --------------------------------------------------
# DOCUMENT UPLOAD
# --------------------------------------------------

@app.post("/documents/upload")
async def upload_document(
    student_id: int = Query(...),
    file: UploadFile = File(...),
    db: Session = Depends(get_db)
):

    student = db.query(Student).filter(
        Student.student_id == student_id
    ).first()

    if not student:
        raise HTTPException(
            status_code=404,
            detail="Student not found. Please login again."
        )

    original_name = Path(file.filename or "").name
    extension = Path(original_name).suffix.lower()

    if extension not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail="Unsupported file format."
        )

    content = await file.read()

    if not content:
        raise HTTPException(
            status_code=400,
            detail="The uploaded file is empty."
        )

    if len(content) > MAX_FILE_SIZE:
        raise HTTPException(
            status_code=413,
            detail="Maximum file size is 50 MB."
        )

    student_folder = UPLOAD_DIR / str(student_id)
    student_folder.mkdir(parents=True, exist_ok=True)

    stored_name = f"{uuid.uuid4().hex}{extension}"
    saved_path = student_folder / stored_name

    try:

        with open(saved_path, "wb") as output_file:
            output_file.write(content)

        page_count = 0

        if extension == ".pdf":

            try:
                with fitz.open(saved_path) as pdf:
                    page_count = pdf.page_count

            except Exception:
                saved_path.unlink(missing_ok=True)

                raise HTTPException(
                    status_code=400,
                    detail="Invalid or damaged PDF file."
                )

        new_document = Document(
            student_id=student_id,
            file_name=original_name,
            file_path=str(saved_path),
            file_type=extension.lstrip("."),
            file_size=len(content),
            page_count=page_count
        )

        db.add(new_document)
        db.commit()
        db.refresh(new_document)

        return {
            "message": "Document uploaded successfully",
            "document_id": new_document.document_id,
            "file_name": new_document.file_name,
            "file_type": new_document.file_type,
            "file_size": new_document.file_size,
            "page_count": new_document.page_count
        }

    except HTTPException:
        raise

    except Exception:
        db.rollback()
        saved_path.unlink(missing_ok=True)

        raise HTTPException(
            status_code=500,
            detail="Unable to upload document."
        )

    finally:
        await file.close()


# --------------------------------------------------
# GET STUDENT DOCUMENTS
# --------------------------------------------------

@app.get("/students/{student_id}/documents")
def get_student_documents(
    student_id: int,
    db: Session = Depends(get_db)
):

    student = db.query(Student).filter(
        Student.student_id == student_id
    ).first()

    if not student:
        raise HTTPException(
            status_code=404,
            detail="Student not found."
        )

    documents = db.query(Document).filter(
        Document.student_id == student_id
    ).order_by(Document.uploaded_at.desc()).all()

    return [
        {
            "document_id": document.document_id,
            "file_name": document.file_name,
            "file_type": document.file_type,
            "file_size": document.file_size,
            "page_count": document.page_count,
            "uploaded_at": document.uploaded_at
        }
        for document in documents
    ]


# --------------------------------------------------
# PAGE SELECTION REQUEST
# --------------------------------------------------

class PageSelection(BaseModel):
    selected_pages: str = Field(
        min_length=1,
        max_length=2000
    )


# --------------------------------------------------
# PARSE AND VALIDATE SELECTED PAGES
# --------------------------------------------------

def parse_selected_pages(
    selection: str,
    total_pages: int
):

    selection = selection.strip()

    if selection.lower() == "all":
        return list(range(1, total_pages + 1))

    if not selection:
        raise HTTPException(
            status_code=400,
            detail="Please enter the pages to select."
        )

    selected = []
    parts = selection.split(",")

    for part in parts:

        part = part.strip()

        if not part:
            raise HTTPException(
                status_code=400,
                detail="Invalid page selection."
            )

        if "-" in part:

            if part.count("-") != 1:
                raise HTTPException(
                    status_code=400,
                    detail=f"Invalid page range: {part}"
                )

            start_text, end_text = part.split("-")

            try:
                start_page = int(start_text.strip())
                end_page = int(end_text.strip())

            except ValueError:
                raise HTTPException(
                    status_code=400,
                    detail=f"Invalid page range: {part}"
                )

            if start_page > end_page:
                raise HTTPException(
                    status_code=400,
                    detail="The starting page cannot exceed the ending page."
                )

            pages = list(
                range(start_page, end_page + 1)
            )

        else:

            try:
                pages = [int(part)]

            except ValueError:
                raise HTTPException(
                    status_code=400,
                    detail=f"Invalid page number: {part}"
                )

        for page in pages:

            if page < 1 or page > total_pages:
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"Page {page} does not exist. "
                        f"This PDF has {total_pages} pages."
                    )
                )

            if page in selected:
                raise HTTPException(
                    status_code=400,
                    detail=f"Page {page} has been selected more than once."
                )

            selected.append(page)

    if not selected:
        raise HTTPException(
            status_code=400,
            detail="No pages were selected."
        )

    return selected


# --------------------------------------------------
# GENERATE SELECTED-PAGE PDF
# --------------------------------------------------

def generate_selected_pdf(
    document: Document,
    student_id: int,
    selection: str
):

    if document.student_id != student_id:
        raise HTTPException(
            status_code=403,
            detail="You cannot access this document."
        )

    if (document.file_type or "").lower() != "pdf":
        raise HTTPException(
            status_code=400,
            detail="Selected-page extraction is currently available for PDF files."
        )

    source_path = Path(document.file_path)

    if not source_path.is_file():
        raise HTTPException(
            status_code=404,
            detail="Original uploaded PDF was not found."
        )

    student_output_folder = GENERATED_DIR / str(student_id)
    student_output_folder.mkdir(parents=True, exist_ok=True)

    output_path = (
        student_output_folder /
        f"{uuid.uuid4().hex}.pdf"
    )

    try:

        with fitz.open(source_path) as source_pdf:

            total_pages = source_pdf.page_count

            selected_pages = parse_selected_pages(
                selection,
                total_pages
            )

            with fitz.open() as output_pdf:

                for page_number in selected_pages:

                    output_pdf.insert_pdf(
                        source_pdf,
                        from_page=page_number - 1,
                        to_page=page_number - 1
                    )

                output_pdf.save(output_path)

        return output_path, selected_pages

    except HTTPException:
        raise

    except Exception:
        output_path.unlink(missing_ok=True)

        raise HTTPException(
            status_code=500,
            detail="Unable to generate the selected-page PDF."
        )


# --------------------------------------------------
# SELECTED-PAGE SCROLLABLE PREVIEW
# --------------------------------------------------

@app.post("/documents/{document_id}/preview")
def preview_selected_pages(
    document_id: int,
    student_id: int = Query(...),
    selection: PageSelection = ...,
    db: Session = Depends(get_db)
):

    document = db.query(Document).filter(
        Document.document_id == document_id
    ).first()

    if not document:
        raise HTTPException(
            status_code=404,
            detail="Document not found."
        )

    output_path, selected_pages = generate_selected_pdf(
        document,
        student_id,
        selection.selected_pages
    )

    return FileResponse(
        path=str(output_path),
        media_type="application/pdf",
        filename="selected_pages_preview.pdf",
        content_disposition_type="inline",
        headers={
            "X-Selected-Page-Count": str(len(selected_pages))
        }
    )


# --------------------------------------------------
# FINAL PRINT-READY PDF DOWNLOAD
# --------------------------------------------------

@app.post("/documents/{document_id}/extract-pages")
def extract_selected_pages(
    document_id: int,
    student_id: int = Query(...),
    selection: PageSelection = ...,
    db: Session = Depends(get_db)
):

    document = db.query(Document).filter(
        Document.document_id == document_id
    ).first()

    if not document:
        raise HTTPException(
            status_code=404,
            detail="Document not found."
        )

    output_path, selected_pages = generate_selected_pdf(
        document,
        student_id,
        selection.selected_pages
    )

    return FileResponse(
        path=str(output_path),
        media_type="application/pdf",
        filename="print_ready_selected_pages.pdf",
        content_disposition_type="attachment",
        headers={
            "X-Selected-Page-Count": str(len(selected_pages))
        }
    )


# --------------------------------------------------
# CREATE PRINT ORDER REQUEST
# --------------------------------------------------

class CreateOrderRequest(BaseModel):

    student_id: int
    document_id: int

    print_type: str = Field(
        pattern="^(Black & White|Colour)$"
    )

    copies: int = Field(
        default=1,
        ge=1,
        le=100
    )

    selected_pages: str = Field(
        min_length=1,
        max_length=2000
    )

    print_sides: str = Field(
        default="Single-sided",
        pattern="^(Single-sided|Double-sided)$"
    )

    orientation: str = Field(
        default="Portrait",
        pattern="^(Portrait|Landscape)$"
    )

    notes: str | None = None


# --------------------------------------------------
# CREATE PRINT ORDER + BACKEND QR GENERATION
# --------------------------------------------------

@app.post("/orders/create")
def create_print_order(
    request: CreateOrderRequest,
    db: Session = Depends(get_db)
):

    qr_path = None

    # Verify student

    student = db.query(Student).filter(
        Student.student_id == request.student_id
    ).first()

    if not student:
        raise HTTPException(
            status_code=404,
            detail="Student not found."
        )

    # Verify document ownership

    document = db.query(Document).filter(
        Document.document_id == request.document_id,
        Document.student_id == request.student_id
    ).first()

    if not document:
        raise HTTPException(
            status_code=404,
            detail="Document not found."
        )

    if (document.file_type or "").lower() != "pdf":
        raise HTTPException(
            status_code=400,
            detail="Print orders currently support PDF files only."
        )

    # Validate the original PDF and selected pages

    source_path = Path(document.file_path)

    if not source_path.is_file():
        raise HTTPException(
            status_code=404,
            detail="Original PDF file was not found."
        )

    try:
        with fitz.open(source_path) as pdf:
            selected_pages = parse_selected_pages(
                request.selected_pages,
                pdf.page_count
            )

    except HTTPException:
        raise

    except Exception:
        raise HTTPException(
            status_code=400,
            detail="Unable to read the original PDF."
        )

    # Backend cost calculation

    cost_per_page = (
        2.00
        if request.print_type == "Black & White"
        else 10.00
    )

    total_pages = len(selected_pages)

    total_cost = (
        cost_per_page *
        total_pages *
        request.copies
    )

    # Generate unique identifiers

    tracking_id = (
        "ORD-" +
        uuid.uuid4().hex[:12].upper()
    )

    pass_token = secrets.token_urlsafe(32)

    qr_folder = QR_DIR / str(request.student_id)
    qr_folder.mkdir(parents=True, exist_ok=True)

    qr_path = qr_folder / f"{pass_token}.png"

    try:

        # Create order

        new_order = PrintOrder(
            tracking_id=tracking_id,
            student_id=request.student_id,
            document_id=request.document_id,
            print_type=request.print_type,
            copies=request.copies,
            selected_pages=selected_pages,
            pages=total_pages,
            print_sides=request.print_sides,
            orientation=request.orientation,
            notes=request.notes,
            status="Pending"
        )

        db.add(new_order)
        db.flush()

        # Save cost estimate

        estimate = CostEstimate(
            order_id=new_order.order_id,
            cost_per_page=cost_per_page,
            total_pages=total_pages,
            copies=request.copies,
            total_cost=total_cost
        )

        db.add(estimate)

        # Generate QR code.
        # The QR contains only the secure token URL.

        qr_url = (
            f"{PUBLIC_API_URL}/passes/{pass_token}"
        )

        qr_image = qrcode.make(qr_url)
        qr_image.save(qr_path)

        # Save QR pass

        new_pass = QRPass(
            order_id=new_order.order_id,
            pass_token=pass_token,
            qr_image_path=str(qr_path),
            pass_status="Active"
        )

        db.add(new_pass)

        # Save recent activity

        activity = RecentActivity(
            student_id=request.student_id,
            order_id=new_order.order_id,
            activity_title="Print order created",
            activity_description=(
                f"Order {tracking_id} was created successfully."
            )
        )

        db.add(activity)

        db.commit()
        db.refresh(new_order)

        return {
            "message": "Print order created successfully",
            "order_id": new_order.order_id,
            "tracking_id": new_order.tracking_id,
            "document_id": document.document_id,
            "document_name": document.file_name,
            "selected_pages": selected_pages,
            "total_pages": total_pages,
            "copies": request.copies,
            "print_type": request.print_type,
            "print_sides": request.print_sides,
            "orientation": request.orientation,
            "cost_per_page": cost_per_page,
            "total_cost": total_cost,
            "status": new_order.status,
            "qr_image_url": (
                f"{PUBLIC_API_URL}/passes/{pass_token}/qr"
            )
        }

    except Exception:
        db.rollback()

        if qr_path:
            qr_path.unlink(missing_ok=True)

        raise HTTPException(
            status_code=500,
            detail="Unable to create the print order."
        )


# --------------------------------------------------
# GET QR IMAGE
# --------------------------------------------------

@app.get("/passes/{pass_token}/qr")
def get_qr_image(
    pass_token: str,
    db: Session = Depends(get_db)
):

    qr_pass = db.query(QRPass).filter(
        QRPass.pass_token == pass_token
    ).first()

    if not qr_pass:
        raise HTTPException(
            status_code=404,
            detail="QR pass not found."
        )

    qr_path = Path(qr_pass.qr_image_path)

    if not qr_path.is_file():
        raise HTTPException(
            status_code=404,
            detail="QR image file not found."
        )

    return FileResponse(
        path=str(qr_path),
        media_type="image/png",
        filename="collection_pass.png"
    )


# --------------------------------------------------
# GET COLLECTION PASS DETAILS
# --------------------------------------------------

@app.get("/passes/{pass_token}")
def get_collection_pass(
    pass_token: str,
    db: Session = Depends(get_db)
):

    qr_pass = db.query(QRPass).filter(
        QRPass.pass_token == pass_token
    ).first()

    if not qr_pass:
        raise HTTPException(
            status_code=404,
            detail="Collection pass not found."
        )

    if qr_pass.pass_status != "Active":
        raise HTTPException(
            status_code=403,
            detail="This collection pass is no longer active."
        )

    order = db.query(PrintOrder).filter(
        PrintOrder.order_id == qr_pass.order_id
    ).first()

    if not order:
        raise HTTPException(
            status_code=404,
            detail="Order not found."
        )

    # Do not expose student personal details in the QR response.

    return {
        "tracking_id": order.tracking_id,
        "status": order.status,
        "pass_status": qr_pass.pass_status,
        "selected_pages": order.selected_pages,
        "pages": order.pages,
        "copies": order.copies,
        "print_type": order.print_type,
        "created_at": order.created_at
    }


# --------------------------------------------------
# TRACK PRINT ORDER
# --------------------------------------------------

@app.get("/orders/track/{tracking_id}")
def track_print_order(
    tracking_id: str,
    db: Session = Depends(get_db)
):

    order = db.query(PrintOrder).filter(
        PrintOrder.tracking_id == tracking_id
    ).first()

    if not order:
        raise HTTPException(
            status_code=404,
            detail="Order not found."
        )

    estimate = db.query(CostEstimate).filter(
        CostEstimate.order_id == order.order_id
    ).first()

    return {
        "order_id": order.order_id,
        "tracking_id": order.tracking_id,
        "document_id": order.document_id,
        "selected_pages": order.selected_pages,
        "pages": order.pages,
        "copies": order.copies,
        "print_type": order.print_type,
        "print_sides": order.print_sides,
        "orientation": order.orientation,
        "total_cost": (
            float(estimate.total_cost)
            if estimate else None
        ),
        "status": order.status,
        "created_at": order.created_at
    }


# --------------------------------------------------
# GET ALL ORDERS FOR A STUDENT
# --------------------------------------------------

@app.get("/students/{student_id}/orders")
def get_student_orders(
    student_id: int,
    db: Session = Depends(get_db)
):

    student = db.query(Student).filter(
        Student.student_id == student_id
    ).first()

    if not student:
        raise HTTPException(
            status_code=404,
            detail="Student not found."
        )

    orders = db.query(PrintOrder).filter(
        PrintOrder.student_id == student_id
    ).order_by(PrintOrder.created_at.desc()).all()

    results = []

    for order in orders:

        estimate = db.query(CostEstimate).filter(
            CostEstimate.order_id == order.order_id
        ).first()

        qr_pass = db.query(QRPass).filter(
            QRPass.order_id == order.order_id
        ).first()

        document = db.query(Document).filter(
            Document.document_id == order.document_id
        ).first()

        results.append({
            "order_id": order.order_id,
            "tracking_id": order.tracking_id,
            "document_name": (
                document.file_name if document else None
            ),
            "selected_pages": order.selected_pages,
            "pages": order.pages,
            "copies": order.copies,
            "print_type": order.print_type,
            "total_cost": (
                float(estimate.total_cost)
                if estimate else None
            ),
            "status": order.status,
            "qr_image_url": (
                f"{PUBLIC_API_URL}/passes/{qr_pass.pass_token}/qr"
                if qr_pass else None
            ),
            "created_at": order.created_at
        })

    return results
