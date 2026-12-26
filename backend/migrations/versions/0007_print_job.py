"""Guard workstation dispatch and retain the latest confirmation for retries."""

import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("code", sa.Column("print_job_id", sa.String(32), nullable=True))
    op.add_column("code", sa.Column("print_job_station", sa.BigInteger(), nullable=True))
    op.add_column("code", sa.Column("print_job_state", sa.String(16), nullable=True))
    op.create_index("ix_code_print_job_id", "code", ["print_job_id"])


def downgrade():
    op.drop_index("ix_code_print_job_id", table_name="code")
    op.drop_column("code", "print_job_state")
    op.drop_column("code", "print_job_station")
    op.drop_column("code", "print_job_id")
