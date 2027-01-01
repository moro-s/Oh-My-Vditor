"""Qualify only a disposable Apache configuration, never a supplied endpoint."""
import base64
from concurrent.futures import ThreadPoolExecutor
import http.client
import os
import ssl
import threading
import time
import apache
from apache import HOST, main, sha

# Pin the entire disposable endpoint to one request worker. Two clients
# still connect independently and the loser must receive HTTP 412.
def serial_service():
    apache.CONFIG += """
ServerLimit 1
StartServers 1
ThreadLimit 1
ThreadsPerChild 1
MaxRequestWorkers 1
MinSpareThreads 1
MaxSpareThreads 2
KeepAlive Off
"""



def qualify(home, port, passwords, trust=None):
    trust = trust or ssl.create_default_context(cafile=home/"cert")
    note = home/"root/R/race.md"
    old = b"before"
    note.write_bytes(old)
    os.utime(note, (1700000000,)*2)
    gate = threading.Barrier(2)
    values = [b"A"*65536, b"C"*65536]

    def send(user, method, data=None, version=None):
        conn = http.client.HTTPSConnection(HOST, port, context=trust, timeout=10)
        headers = {"Authorization": "Basic "+base64.b64encode((user+":"+passwords[user]).encode()).decode()}
        if version:
            headers["If-Match"] = version
        try:
            if "MaxRequestWorkers 1" not in apache.CONFIG:
                conn.connect()
            if method == "PUT":
                gate.wait(timeout=10)
            conn.request(method, "/R/race.md", body=data, headers=headers)
            r = conn.getresponse()
            return r.status, r.getheader("ETag"), r.read()
        finally:
            conn.close()

    status, tag, data = send("B", "GET")
    assert status == 200 and data == old and tag.startswith('"')
    with ThreadPoolExecutor(max_workers=2) as pool:
        requests = [pool.submit(send, user, "PUT", value, tag) for user, value in zip("AC", values)]
        results = [task.result()[0] for task in requests]
    final = note.read_bytes()
    print("Two concurrent If-Match", results, "final", sha(final), "complete", final in values)
    assert sorted(results) == [204, 412] and final == values[results.index(204)]
    time.sleep(2)
    status, tag, data = send("B", "GET")
    assert status == 200 and data == final and tag.startswith('"')
    return tag


if __name__ == "__main__":
    import sys
    if "--serial" in sys.argv:
        serial_service()
    main(qualify)
