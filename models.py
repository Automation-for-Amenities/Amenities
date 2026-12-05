
from sqlalchemy import (
    Column, Integer, String, Text, ForeignKey,
    Numeric, TIMESTAMP, Boolean, BigInteger, text, JSON
)
from database import Base


class Student(Base):
    __tablename__ = "students"

    student_id = Column(Integer, primary_key=True, index=True)
    student_name = Column(String(100), nullable=False)
    roll_number = Column(String(30), unique=True, nullable=False, index=True)
    department = Column(String(100), nullable=False)
    created_at = Column(TIMESTAMP, server_default=text("CURRENT_TIMESTAMP"))


class Document(Base):
    __tablename__ = "documents"

    document_id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("students.student_id"), nullable=False)
    file_name = Column(String(255), nullable=False)
    file_path = Column(Text, nullable=False)
    file_type = Column(String(30))
    file_size = Column(BigInteger)
    page_count = Column(Integer, default=0)
    document_status = Column(String(30), server_default=text("'Uploaded'"))
    uploaded_at = Column(TIMESTAMP, server_default=text("CURRENT_TIMESTAMP"))


class PrintOrder(Base):
    __tablename__ = "print_orders"

    order_id = Column(Integer, primary_key=True, index=True)
    tracking_id = Column(String(100), unique=True, index=True)
    student_id = Column(Integer, ForeignKey("students.student_id"), nullable=False)
    document_id = Column(Integer, ForeignKey("documents.document_id"), nullable=False)

    print_type = Column(String(50), nullable=False)
    copies = Column(Integer, nullable=False, server_default=text("1"))

    # Exact selected pages, for example [2, 5, 8, 9, 10]
    selected_pages = Column(JSON, nullable=False)
    pages = Column(Integer, nullable=False)

    print_sides = Column(String(30), default="Single-sided")
    orientation = Column(String(30), default="Portrait")
    notes = Column(Text)

    status = Column(String(30), server_default=text("'Pending'"))
    created_at = Column(TIMESTAMP, server_default=text("CURRENT_TIMESTAMP"))


class CostEstimate(Base):
    __tablename__ = "cost_estimates"

    estimate_id = Column(Integer, primary_key=True, index=True)
    order_id = Column(Integer, ForeignKey("print_orders.order_id"), unique=True, nullable=False)
    cost_per_page = Column(Numeric(10, 2), nullable=False)
    total_pages = Column(Integer, nullable=False)
    copies = Column(Integer, nullable=False, server_default=text("1"))
    total_cost = Column(Numeric(10, 2), nullable=False)
    created_at = Column(TIMESTAMP, server_default=text("CURRENT_TIMESTAMP"))


class QRPass(Base):
    __tablename__ = "qr_passes"

    pass_id = Column(Integer, primary_key=True, index=True)
    order_id = Column(Integer, ForeignKey("print_orders.order_id"), unique=True, nullable=False)
    pass_token = Column(String(150), unique=True, nullable=False, index=True)
    qr_image_path = Column(Text)
    pass_status = Column(String(30), server_default=text("'Active'"))
    created_at = Column(TIMESTAMP, server_default=text("CURRENT_TIMESTAMP"))


class RecentActivity(Base):
    __tablename__ = "recent_activities"

    activity_id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("students.student_id"), nullable=False)
    order_id = Column(Integer, ForeignKey("print_orders.order_id"))
    activity_title = Column(String(150), nullable=False)
    activity_description = Column(Text)
    created_at = Column(TIMESTAMP, server_default=text("CURRENT_TIMESTAMP"))


class Feedback(Base):
    __tablename__ = "feedback"

    feedback_id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("students.student_id"), nullable=False)
    category = Column(String(100))
    rating = Column(Integer)
    message = Column(Text, nullable=False)
    created_at = Column(TIMESTAMP, server_default=text("CURRENT_TIMESTAMP"))


class CampusFile(Base):
    __tablename__ = "campus_files"

    campus_file_id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("students.student_id"), nullable=False)
    file_name = Column(String(255), nullable=False)
    file_path = Column(Text, nullable=False)
    title = Column(String(255))
    subject = Column(String(150))
    description = Column(Text)
    file_size = Column(BigInteger)
    uploaded_at = Column(TIMESTAMP, server_default=text("CURRENT_TIMESTAMP"))


class TemporaryVault(Base):
    __tablename__ = "temporary_vault"

    vault_id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("students.student_id"), nullable=False)
    file_name = Column(String(255), nullable=False)
    file_path = Column(Text, nullable=False)
    file_size = Column(BigInteger)
    saved_at = Column(TIMESTAMP, server_default=text("CURRENT_TIMESTAMP"))
    expires_at = Column(TIMESTAMP, nullable=False)


class Payment(Base):
    __tablename__ = "payments"

    payment_id = Column(Integer, primary_key=True, index=True)
    order_id = Column(Integer, ForeignKey("print_orders.order_id"), nullable=False)
    amount = Column(Numeric(10, 2), nullable=False)
    payment_method = Column(String(50))
    payment_status = Column(String(30), server_default=text("'Pending'"))
    transaction_reference = Column(String(150))
    created_at = Column(TIMESTAMP, server_default=text("CURRENT_TIMESTAMP"))
