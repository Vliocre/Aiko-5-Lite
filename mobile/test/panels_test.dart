import 'package:aiko_lite/api.dart';
import 'package:aiko_lite/panels.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

class TestApi extends Api {
  TestApi() : super('https://aiko.test', 'test-token');
  Map<String, dynamic>? created;
  @override
  Future<dynamic> call(
    String path, [
    String method = 'GET',
    Map<String, dynamic>? body,
  ]) async {
    switch (path) {
      case '/finance':
        return {'status': null, 'expenses': []};
      case '/reminders':
        return [];
      case '/daget':
        return {
          'campaigns': [],
          'sticker': {'configured': false},
        };
      case '/groups':
        return [
          {'groupId': '123@g.us', 'name': 'Klub Aiko'},
        ];
      case '/daget/campaigns':
        created = body;
        return {
          'campaign': {'id': 1},
        };
      default:
        throw StateError(path);
    }
  }
}

void main() {
  testWidgets('Catatan baru bisa mengatur anggaran sebelum memiliki saldo', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(home: Scaffold(body: Notes(TestApi()))),
    );
    await tester.pumpAndSettle();
    expect(find.textContaining('Atur anggaran mingguan'), findsOneWidget);
    expect(find.text('Buat pengingat'), findsOneWidget);
  });
  testWidgets('Form Daget mengirim target grup, jumlah slot dan link HTTPS', (
    tester,
  ) async {
    final api = TestApi();
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: Daget(api))));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Buat sesi'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    final inputs = find.byType(TextFormField);
    await tester.enterText(inputs.at(0), 'Jumat');
    await tester.enterText(inputs.at(1), '2');
    await tester.enterText(
      inputs.at(2),
      'https://example.org/a\nhttps://example.org/b',
    );
    await tester.tap(find.text('Semua grup'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.tap(find.text('Klub Aiko').last);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.tap(find.text('Simpan'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(api.created, {
      'title': 'Jumat',
      'groupId': '123@g.us',
      'maxSlots': 2,
      'links': ['https://example.org/a', 'https://example.org/b'],
    });
  });
}
