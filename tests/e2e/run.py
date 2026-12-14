from pathlib import Path
import os, socket, subprocess, sys, time, urllib.request

root = Path(__file__).resolve().parents[2]
os.chdir(root)
children = []
# Reserve a separate testing environment. Refuse to use an existing chain.
for port in (18002, 18545, 13002, 14200):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", port))

try:
    for directory, command, address in [
        ('ai-module',[sys.executable,'-m','uvicorn','app.main:app','--host','127.0.0.1','--port','18002'],'18002/health'),
        ('blockchain',['node','node_modules/hardhat/internal/cli/cli.js','node','--hostname','127.0.0.1','--port','18545'],'18545/')]:
        p=subprocess.Popen(command,cwd=root/directory,env=dict(os.environ,ALLOW_EXTERNAL_AI='false'),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        children.append(p)
        for i in range(90):
            if p.poll() is not None: raise RuntimeError(directory+' stopped')
            try:
                req=urllib.request.Request('http://127.0.0.1:'+address)
                if directory=='blockchain':
                    req.data=b'{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}'
                    req.add_header('Content-Type','application/json')
                urllib.request.urlopen(req,timeout=3).close()
                print(directory,'ready',flush=True)
                break
            except OSError: time.sleep(1)
        else: raise RuntimeError(directory+' unavailable')
    subprocess.run(['node','tests/e2e/browser.cjs'],check=True,timeout=240)
finally:
    for child in children:
        if child.poll() is None:
            child.terminate()
            child.wait(timeout=10)
