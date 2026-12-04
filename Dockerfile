# 스코어메이트 + Audiveris (악보 인식 엔진) 올인원 이미지
FROM ubuntu:24.04

ARG AUDIVERIS_VERSION=5.8.1
ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
        python3 python3-venv ca-certificates wget fontconfig \
    && wget -q -O /tmp/audiveris.deb \
        "https://github.com/Audiveris/audiveris/releases/download/${AUDIVERIS_VERSION}/Audiveris-${AUDIVERIS_VERSION}-ubuntu24.04-x86_64.deb" \
    && apt-get install -y /tmp/audiveris.deb \
    && rm -f /tmp/audiveris.deb && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN python3 -m venv /venv && /venv/bin/pip install --no-cache-dir -r requirements.txt
COPY server ./server
COPY web ./web

# 컨테이너 밖에서 접속 → 비밀번호 필수: docker run -p 127.0.0.1:8765:8765 -e SCOREMATE_PASSWORD=... scoremate
# (SCOREMATE_PASSWORD가 없으면 밖에서 오는 요청은 모두 거절)
ENV HOST=0.0.0.0 ALLOW_REMOTE=1 PORT=8765 NO_BROWSER=1 AUDIVERIS=/opt/audiveris/bin/Audiveris
EXPOSE 8765
CMD ["/venv/bin/python", "server/app.py"]
