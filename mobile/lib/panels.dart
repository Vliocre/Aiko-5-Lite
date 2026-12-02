import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import 'api.dart';
import 'common.dart';

class Bot extends StatefulWidget {
  final Api api;
  const Bot(this.api, {super.key});
  @override
  State<Bot> createState() => _BotState();
}

class _BotState extends State<Bot> {
  final changes = StreamController<void>.broadcast();
  StreamSubscription<Data>? subscription;
  Timer? retry, debounce;
  String? code;
  @override
  void initState() {
    super.initState();
    listen();
  }

  void listen() {
    subscription = widget.api.events().listen(
      (event) {
        if (!mounted) return;
        if (event['event'] == 'status_update' &&
            (event['data']['connected'] == true ||
                event['data']['qrData'] == null)) {
          setState(() => code = null);
        }
        if (![
          'status_update',
          'new_message',
          'features_update',
        ].contains(event['event'])) {
          return;
        }
        debounce ??= Timer(const Duration(milliseconds: 600), () {
          debounce = null;
          if (mounted) changes.add(null);
        });
      },
      onError: (Object _) {},
      onDone: () {
        if (mounted) retry = Timer(const Duration(seconds: 5), listen);
      },
    );
  }

  @override
  void dispose() {
    subscription?.cancel();
    retry?.cancel();
    debounce?.cancel();
    changes.close();
    super.dispose();
  }

  @override
  Widget build(
    BuildContext context,
  ) => Panel(widget.api, const ['/status', '/features', '/logs'], (
    c,
    rows,
    run,
  ) {
    final status = rows[0],
        online = status['connected'] == true,
        qr = status['qrImage'] as String?;
    final features = rows[1] as Data;
    const labels = {
      'aiChat': 'Chat AI',
      'privateChat': 'Chat pribadi',
      'sticker': 'Stiker',
      'moderation': 'Moderasi grup',
      'autonomousMood': 'Perubahan mood',
      'mediaUnderstanding': 'Pemahaman media',
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ListTile(
          contentPadding: EdgeInsets.zero,
          leading: Icon(online ? Icons.link : Icons.link_off),
          title: Text(online ? 'WhatsApp terhubung' : 'WhatsApp terputus'),
          subtitle: Text(
            status['lastError'] ?? '${status['messagesToday']} pesan hari ini',
          ),
        ),
        if (!online && qr != null && qr.isNotEmpty)
          Center(
            child: Image.memory(
              base64Decode(qr.split(',').last),
              width: 240,
              semanticLabel: 'QR WhatsApp untuk perangkat tertaut',
            ),
          ),
        if (!online && qr != null && qr.isNotEmpty)
          OutlinedButton(
            onPressed: () => run(() async {
              final v = await fields(c, 'Kode pairing', {
                'phone': 'Nomor WhatsApp (62...)',
              });
              if (v == null) return;
              final result = await widget.api.call(
                '/connection/pair',
                'POST',
                v,
              );
              if (mounted) setState(() => code = result['code']);
            }),
            child: const Text('Minta kode pairing'),
          ),
        if (code != null && !online)
          Center(
            child: SelectableText(
              code!,
              style: Theme.of(c).textTheme.headlineMedium,
            ),
          ),
        Wrap(
          spacing: 8,
          children: [
            TextButton.icon(
              icon: const Icon(Icons.refresh),
              label: const Text('Hubungkan ulang'),
              onPressed: () => run(() async {
                await widget.api.call('/connection/reconnect', 'POST');
                if (mounted) setState(() => code = null);
              }),
            ),
            if (online)
              TextButton(
                onPressed: () => run(() async {
                  if (await confirm(c, 'Keluarkan akun WhatsApp?', 'Keluar')) {
                    await widget.api.call('/connection/logout', 'POST');
                  }
                }),
                child: const Text('Logout'),
              ),
          ],
        ),
        const Heading('Fitur bot'),
        for (final e in features.entries)
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(labels[e.key] ?? e.key),
            value: e.value == true,
            onChanged: (v) => run(() async {
              await widget.api.call('/features', 'POST', {e.key: v});
            }),
          ),
        const Heading('Pesan terbaru'),
        if ((rows[2] as List).isEmpty) const Text('Belum ada pesan WhatsApp.'),
        for (final log in rows[2])
          ListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(log['sender']),
            subtitle: Text(
              '${log['groupId'] ?? 'Chat pribadi'} \u00b7 ${log['timestamp']} UTC',
            ),
          ),
      ],
    );
  }, changes: changes.stream);
}

class Daget extends StatelessWidget {
  final Api api;
  const Daget(this.api, {super.key});
  List<String> links(String? value) =>
      (value ?? '').split(RegExp(r'\s+')).where((s) => s.isNotEmpty).toList();
  @override
  Widget build(
    BuildContext context,
  ) => Panel(api, const ['/daget', '/groups'], (c, rows, run) {
    final data = rows.first;
    final groups = {
      'all': 'Semua grup',
      for (final g in rows[1]) g['groupId'] as String: g['name'] as String,
    };
    final sticker = data['sticker'];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        FilledButton.icon(
          icon: const Icon(Icons.add),
          label: const Text('Buat sesi'),
          onPressed: () => run(() async {
            final v = await fields(
              c,
              'Sesi Dana Kaget',
              {
                'title': 'Judul sesi',
                'slots': 'Jumlah slot (1-500)',
                'links': 'Link HTTPS per baris',
              },
              numeric: {'slots'},
              multiline: {'links'},
              groups: groups,
            );
            if (v == null) return;
            final slots = int.parse(v['slots']!);
            if (slots < 1 || slots > 500) {
              throw const FormatException('Jumlah slot harus 1?500.');
            }
            await api.call('/daget/campaigns', 'POST', {
              'title': v['title'],
              'groupId': v['groupId'] ?? 'all',
              'maxSlots': slots,
              'links': links(v['links']),
            });
          }),
        ),
        const Heading('Sesi dan klaim'),
        if ((data['campaigns'] as List).isEmpty)
          const Text('Belum ada sesi Dana Kaget.'),
        for (final session in data['campaigns'])
          ExpansionTile(
            tilePadding: EdgeInsets.zero,
            title: Text(session['title']),
            subtitle: Text(
              '${groups[session['groupId'] ?? 'all'] ?? session['groupId']} \u00b7 ${session['claimedCount']}/${session['maxSlots']} klaim \u00b7 ${session['active'] == true ? 'Aktif' : 'Ditutup'}',
            ),
            children: [
              if ((session['claims'] as List).isEmpty)
                const ListTile(title: Text('Belum ada yang klaim.')),
              for (final claim in session['claims'])
                ListTile(
                  title: Text(claim['userName']),
                  subtitle: Text(claim['userId']),
                  trailing: Text('#${claim['slotNumber']}'),
                ),
              if (session['active'] == true)
                Wrap(
                  spacing: 4,
                  children: [
                    TextButton(
                      onPressed: () => run(() async {
                        final v = await fields(
                          c,
                          'Tambah slot',
                          {'slots': 'Jumlah slot tambahan'},
                          numeric: {'slots'},
                        );
                        if (v != null) {
                          await api.call(
                            '/daget/campaigns/${session['id']}/slots',
                            'POST',
                            {'addSlots': int.parse(v['slots']!)},
                          );
                        }
                      }),
                      child: const Text('Tambah slot'),
                    ),
                    TextButton(
                      onPressed: () => run(() async {
                        final v = await fields(
                          c,
                          'Tambah link',
                          {'links': 'Link HTTPS per baris'},
                          multiline: {'links'},
                        );
                        if (v != null) {
                          await api.call(
                            '/daget/campaigns/${session['id']}/slots',
                            'POST',
                            {'extraLinks': links(v['links'])},
                          );
                        }
                      }),
                      child: const Text('Tambah link'),
                    ),
                    TextButton(
                      onPressed: () => run(() async {
                        if (await confirm(c, 'Tutup sesi ini?', 'Tutup sesi')) {
                          await api.call(
                            '/daget/campaigns/${session['id']}/close',
                            'POST',
                          );
                        }
                      }),
                      child: const Text('Tutup sesi'),
                    ),
                  ],
                ),
            ],
          ),
        const Heading('Stiker klaim'),
        if (sticker['previewDataUrl'] != null)
          Align(
            alignment: Alignment.centerLeft,
            child: Image.memory(
              base64Decode(sticker['previewDataUrl'].split(',').last),
              width: 96,
            ),
          ),
        Wrap(
          children: [
            TextButton.icon(
              icon: const Icon(Icons.photo_outlined),
              label: const Text('Pilih stiker'),
              onPressed: () => run(() async {
                final img = await photo(ImageSource.gallery);
                if (img != null) {
                  await api.call('/daget/sticker', 'POST', {
                    'imageBase64': img,
                  });
                }
              }),
            ),
            if (sticker['configured'] == true)
              TextButton(
                onPressed: () => run(() async {
                  if (await confirm(c, 'Hapus stiker klaim?', 'Hapus')) {
                    await api.call('/daget/sticker', 'DELETE');
                  }
                }),
                child: const Text('Hapus stiker'),
              ),
          ],
        ),
      ],
    );
  });
}

class Notes extends StatelessWidget {
  final Api api;
  const Notes(this.api, {super.key});
  String money(dynamic amount) =>
      'Rp ${(amount as num).round().toString().replaceAllMapped(RegExp(r'(\d)(?=(\d{3})+(?!\d))'), (m) => '${m[1]}.')}';
  @override
  Widget build(
    BuildContext context,
  ) => Panel(api, const ['/finance', '/reminders'], (c, rows, run) {
    final finance = rows[0], status = finance['status'];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const Heading('Sisa anggaran minggu ini'),
        if (status == null)
          const Text('Atur anggaran mingguan untuk melihat saldo.')
        else
          Text(
            money(status['remainingWeeklyBudget']),
            style: Theme.of(c).textTheme.headlineMedium,
          ),
        if (status != null)
          Text('Pengeluaran ${money(status['totalSpentThisWeek'])}'),
        Wrap(
          children: [
            for (final entry in {
              'budget': 'Anggaran',
              'income': 'Pemasukan',
              'expense': 'Pengeluaran',
            }.entries)
              TextButton(
                onPressed: () => run(() async {
                  final v = await fields(
                    c,
                    entry.value,
                    {
                      'amount': 'Jumlah rupiah',
                      if (entry.key != 'budget') 'description': 'Keterangan',
                    },
                    numeric: {'amount'},
                  );
                  if (v != null) {
                    await api.call('/finance/${entry.key}', 'POST', {
                      (entry.key == 'budget' ? 'weeklyBudget' : 'amount'):
                          int.parse(v['amount']!),
                      if (v.containsKey('description'))
                        'description': v['description'],
                    });
                  }
                }),
                child: Text(entry.value),
              ),
          ],
        ),
        for (final item in (finance['expenses'] as List).take(5))
          ListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(item['description']),
            trailing: Text(money(item['amount'])),
          ),
        const Heading('Pengingat WhatsApp'),
        OutlinedButton.icon(
          icon: const Icon(Icons.add_alarm),
          label: const Text('Buat pengingat'),
          onPressed: () => run(() async {
            final v = await fields(c, 'Buat pengingat', {
              'message': 'Ingatkan saya untuk...',
            });
            if (v == null || !c.mounted) return;
            final now = DateTime.now();
            final date = await showDatePicker(
              context: c,
              firstDate: DateUtils.dateOnly(now),
              lastDate: DateTime(now.year + 10),
              initialDate: now,
            );
            if (date == null || !c.mounted) return;
            final time = await showTimePicker(
              context: c,
              initialTime: TimeOfDay.now(),
            );
            if (time == null) return;
            await api.call('/reminders', 'POST', {
              'message': v['message'],
              'dueTime': DateTime(
                date.year,
                date.month,
                date.day,
                time.hour,
                time.minute,
              ).millisecondsSinceEpoch,
            });
          }),
        ),
        if ((rows[1] as List).isEmpty) const Text('Belum ada pengingat aktif.'),
        for (final r in rows[1])
          ListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(r['message']),
            subtitle: Text(
              DateTime.fromMillisecondsSinceEpoch(r['dueTime'])
                  .toLocal()
                  .toString()
                  .substring(0, 16),
            ),
            trailing: IconButton(
              tooltip: 'Batalkan pengingat',
              icon: const Icon(Icons.close),
              onPressed: () => run(() async {
                if (await confirm(
                  c,
                  'Batalkan pengingat ini?',
                  'Batalkan pengingat',
                )) {
                  await api.call('/reminders/${r['id']}', 'DELETE');
                }
              }),
            ),
          ),
      ],
    );
  });
}
