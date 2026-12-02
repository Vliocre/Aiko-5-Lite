import 'package:flutter/material.dart';

import 'api.dart';
import 'common.dart';
import 'chat.dart';
import 'panels.dart';

void main() => runApp(const AikoLite());

class AikoLite extends StatelessWidget {
  const AikoLite({super.key});
  ThemeData theme(Brightness brightness) => ThemeData(
    useMaterial3: true,
    colorScheme: ColorScheme.fromSeed(
      seedColor: const Color(0xff9e3863),
      brightness: brightness,
    ),
    inputDecorationTheme: const InputDecorationTheme(
      border: OutlineInputBorder(),
    ),
  );
  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'Aiko 5 Lite',
    debugShowCheckedModeBanner: false,
    theme: theme(Brightness.light),
    darkTheme: theme(Brightness.dark),
    home: const Home(),
  );
}

class Home extends StatefulWidget {
  const Home({super.key});
  @override
  State<Home> createState() => _HomeState();
}

class _HomeState extends State<Home> {
  Api? api;
  bool ready = false;
  int index = 0;
  @override
  void initState() {
    super.initState();
    Api.load().then((v) {
      if (mounted) {
        setState(() {
          api = v;
          ready = true;
        });
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    if (!ready) {
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }
    if (api == null) return Settings(onSaved: (v) => setState(() => api = v));
    final names = ['Chat Aiko', 'WhatsApp', 'Dana Kaget', 'Catatan'];
    return Scaffold(
      appBar: AppBar(
        title: Text(names[index]),
        actions: [
          IconButton(
            tooltip: 'Pengaturan server',
            icon: const Icon(Icons.settings_outlined),
            onPressed: () {
              Navigator.push(
                context,
                MaterialPageRoute(
                  builder: (c) => Settings(
                    api: api,
                    onSaved: (v) {
                      Navigator.pop(c);
                      setState(() => api = v);
                    },
                  ),
                ),
              );
            },
          ),
        ],
      ),
      body: SafeArea(
        child: KeyedSubtree(
          key: ObjectKey(api),
          child: IndexedStack(
            index: index == 0 ? 0 : 1,
            children: [
              Chat(api!),
              if (index > 0)
                [Bot(api!), Daget(api!), Notes(api!)][index - 1]
              else
                const SizedBox(),
            ],
          ),
        ),
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: index,
        onDestinationSelected: (v) => setState(() => index = v),
        destinations: const [
          NavigationDestination(
            icon: Icon(Icons.chat_bubble_outline),
            label: 'Chat',
          ),
          NavigationDestination(icon: Icon(Icons.phone_android), label: 'Bot'),
          NavigationDestination(icon: Icon(Icons.redeem), label: 'Daget'),
          NavigationDestination(icon: Icon(Icons.event_note), label: 'Catatan'),
        ],
      ),
    );
  }
}

class Settings extends StatefulWidget {
  final Api? api;
  final ValueChanged<Api> onSaved;
  const Settings({this.api, required this.onSaved, super.key});
  @override
  State<Settings> createState() => _SettingsState();
}

class _SettingsState extends State<Settings> {
  late final url = TextEditingController(text: widget.api?.base.toString());
  late final token = TextEditingController(text: widget.api?.token);
  String? error;
  bool busy = false;
  @override
  void dispose() {
    url.dispose();
    token.dispose();
    super.dispose();
  }

  Future<void> save() async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final next = Api(url.text, token.text);
      await next.call('/status');
      await next.save();
      if (mounted) widget.onSaved(next);
    } catch (e) {
      if (mounted) setState(() => error = errorText(e));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Aiko 5 Lite')),
    body: SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(24),
        children: [
          const Heading('Hubungkan server'),
          const SizedBox(height: 12),
          TextField(
            controller: url,
            keyboardType: TextInputType.url,
            autocorrect: false,
            decoration: const InputDecoration(
              labelText: 'URL server',
              hintText: 'https://aiko.example.com',
            ),
          ),
          const SizedBox(height: 16),
          TextField(
            controller: token,
            obscureText: true,
            enableSuggestions: false,
            autocorrect: false,
            decoration: const InputDecoration(labelText: 'Token owner'),
          ),
          if (error != null)
            Padding(
              padding: const EdgeInsets.only(top: 12),
              child: Text(error!),
            ),
          const SizedBox(height: 20),
          FilledButton(
            onPressed: busy ? null : save,
            child: Text(busy ? 'Memeriksa server...' : 'Hubungkan dan simpan'),
          ),
        ],
      ),
    ),
  );
}
