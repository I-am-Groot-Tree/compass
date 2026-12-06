from alembic import context

config = context.config
if context.is_offline_mode():
    context.configure(url="postgresql+psycopg://", literal_binds=True)
else:
    context.configure(connection=config.attributes["connection"])
with context.begin_transaction():
    context.run_migrations()
