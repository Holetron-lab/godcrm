"""Mock ТОиР API: создаёт заявки на дефектовку по supplied synthetic contract."""
import os
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from mock_ml.app import SESSIONS, VEHICLES


class Reference(BaseModel):
    manual: str = Field(min_length=1, examples=["236-3902150-Б РЭ"], description="Название или обозначение документа")
    pdf_page: int = Field(ge=1, description="Номер страницы PDF")


class TicketRequest(BaseModel):
    vehicle_id: str = Field(min_length=1, examples=["M333YK47"])
    session_id: str = Field(min_length=1, examples=["S-0005"])
    anomaly_type: str = Field(pattern=r"^F(0[1-9]|1[0-4])$", description="Значение anomaly_type из ответа /diagnose")
    conclusion: str = Field(min_length=1, description="Диагноз")
    urgency: Literal["low", "medium", "high"] = Field(description="Приоритет")
    operations: list[str] = Field(min_length=1, description="Работы")
    spare_parts: list[str] = Field(description="Запчасти, список может быть пустым")
    references: list[Reference] = Field(min_length=1, description="Ссылки на источники")


class TicketResponse(BaseModel):
    ticket_id: str
    status: Literal["created"]


app = FastAPI(
    title="НейроДВС Mock ТОиР",
    version="mock-v1",
    description="Заглушка системы технического обслуживания и ремонта для хакатона «ИИкузница».",
)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

_next_ticket = 1


@app.get("/health")
def health():
    return {"status": "ok", "service": "mock-toir", "vehicles": len(VEHICLES), "sessions": len(SESSIONS)}


@app.post("/tickets", response_model=TicketResponse, status_code=201,
          responses={404: {"description": "Неизвестный vehicle_id или session_id"}})
def create_ticket(req: TicketRequest):
    global _next_ticket
    if req.vehicle_id not in VEHICLES:
        raise HTTPException(status_code=404, detail="vehicle_id not found")
    if (req.vehicle_id, req.session_id) not in SESSIONS:
        raise HTTPException(status_code=404, detail="session_id not found for this vehicle_id")
    ticket_id = f"TKT-{_next_ticket:04d}"
    _next_ticket += 1
    return {"ticket_id": ticket_id, "status": "created"}
