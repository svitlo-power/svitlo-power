FROM python:3.12-slim

WORKDIR /svitlo-power-grid-reporter-legacy

# Version argument (injected at build time)
ARG VERSION=0000.00.00
RUN mkdir -p /app && echo "${VERSION}" > /app/VERSION

COPY grid-reporter-legacy/requirements.txt /svitlo-power-grid-reporter-legacy/
COPY shared/python /shared/python

RUN pip install --upgrade pip --root-user-action=ignore
RUN pip install --no-cache-dir -r requirements.txt --root-user-action=ignore

COPY grid-reporter-legacy/ /svitlo-power-grid-reporter-legacy/

CMD ["python", "/svitlo-power-grid-reporter-legacy/run.py"]
