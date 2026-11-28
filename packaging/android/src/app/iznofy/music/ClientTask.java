package app.iznofy.music;

import java.net.Socket;

public class ClientTask implements Runnable {
    private final IznofyServer server;
    private final Socket socket;

    public ClientTask(IznofyServer server, Socket socket) {
        this.server = server;
        this.socket = socket;
    }

    @Override
    public void run() {
        server.handleClient(socket);
    }
}
