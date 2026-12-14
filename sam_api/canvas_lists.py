from datetime import date
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

UUID_PATTERN = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"


class ListRow(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    id: Annotated[str, StringConstraints(pattern=f"^{UUID_PATTERN}$")]
    label: Annotated[str, Field(max_length=120)]
    checked: bool
    phone: Annotated[str, StringConstraints(pattern=r"^(?:\+[1-9][0-9]{6,14})?$")]
    personId: Annotated[str, StringConstraints(pattern=f"^(?:{UUID_PATTERN})?$")]
    date: Annotated[
        str, StringConstraints(pattern=r"^(?:[0-9]{4}-[0-9]{2}-[0-9]{2})?$")
    ]
    status: Literal["New", "Contacted", "Follow-up", "Qualified", "Closed"]
    notes: Annotated[str, Field(max_length=240)]

    @field_validator("date")
    @classmethod
    def calendar_date(cls, value: str) -> str:
        if value:
            date.fromisoformat(value)
        return value


class CanvasList(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    kind: Literal["list"]
    template: Literal["checklist", "leads"]
    rows: Annotated[list[ListRow], Field(max_length=50)]

    @field_validator("rows")
    @classmethod
    def unique_rows(cls, rows: list[ListRow]) -> list[ListRow]:
        if len({row.id for row in rows}) != len(rows):
            raise ValueError("Duplicate list row ID")
        return rows
