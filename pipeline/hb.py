# Runs the Harbor CLI through Python (some Windows machines block the generated harbor.exe launcher).
from harbor.cli.main import app
app()
