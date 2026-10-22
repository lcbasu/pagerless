import 'package:flutter/widgets.dart';
import 'package:pagerless/flutter.dart';

void main() {
  PagerlessFlutter.init(
    key: 'pl_pub_...', // Settings → Ingest keys → New client key
    options: const PagerlessOptions(service: 'shop-app', release: '2.4.0+118'),
  );
  runApp(const ShopApp());
}

class ShopApp extends StatelessWidget {
  const ShopApp({super.key});

  @override
  Widget build(BuildContext context) {
    return WidgetsApp(
      color: const Color(0xFF0B57D0),
      navigatorObservers: <NavigatorObserver>[PagerlessNavigatorObserver()],
      onGenerateRoute: (settings) => PageRouteBuilder<void>(
        settings: settings,
        pageBuilder: (_, __, ___) => const Center(child: Text('Shop')),
      ),
    );
  }
}
